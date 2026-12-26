package encode

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"os/exec"
	"strconv"
	"strings"
)

type TrackKind string

const (
	KindVideo TrackKind = "video"
	KindAudio TrackKind = "audio"
)

const (
	CodecCopy = "copy"
	CodecFlac = "flac"
	CodecAac  = "aac"
	CodecH264 = "h264"
)

// Track là một track cần có dưới dạng fMP4: chép nguyên hoặc mã hoá lại.
type Track struct {
	ID          string
	Kind        TrackKind
	Codec       string
	SourceCodec string
	// AudioIndex đếm trong các track tiếng của file.
	AudioIndex int
	// Tiếng AAC: bitrate đích; Transcode hình: trần bitrate.
	BitrateKbps int
	// Chỉ dùng cho Transcode hình. MaxFps 0: giữ mọi frame của file gốc.
	Height int
	MaxFps int
}

func (t Track) TranscodesVideo() bool { return t.Kind == KindVideo && t.Codec == CodecH264 }

func (t Track) Validate() error {
	switch {
	case t.ID == "":
		return fmt.Errorf("track thiếu id")
	case t.Kind == KindVideo && t.Codec == CodecCopy:
		return nil
	case t.TranscodesVideo() && t.Height > 0 && t.Height%2 == 0 && t.MaxFps >= 0 && t.BitrateKbps > 0:
		return nil
	case t.Kind == KindAudio && t.AudioIndex >= 0 && (t.Codec == CodecCopy || t.Codec == CodecFlac):
		return nil
	case t.Kind == KindAudio && t.AudioIndex >= 0 && t.Codec == CodecAac && t.BitrateKbps > 0:
		return nil
	default:
		return fmt.Errorf("track %s không tạo được: %s %s", t.ID, t.Kind, t.Codec)
	}
}

// TrackArgs là bộ cờ đã qua cổng đo PTS 304/304 (docs/research/media-delivery.md mục 5, 9). Đổi cờ nào cũng phải chạy lại
// pts-gate-lab.sh. seekMs tính theo thời gian media: ffmpeg tự cộng start_time của file.
func TrackArgs(track Track, path string, seekMs int64) []string {
	seek := strconv.FormatFloat(float64(seekMs)/1000, 'f', 3, 64)
	args := []string{"-v", "error", "-nostdin", "-ss", seek, "-copyts", "-i", path}
	if track.TranscodesVideo() {
		args = append(args, "-map", "0:v:0", "-vf", videoFilter(track),
			"-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-bf", "0",
			"-maxrate", strconv.Itoa(track.BitrateKbps)+"k", "-bufsize", strconv.Itoa(2*track.BitrateKbps)+"k",
			"-fps_mode", "passthrough", "-enc_time_base", "1:90000", "-video_track_timescale", "90000",
			"-force_key_frames", "expr:if(isnan(prev_forced_t),1,gte(t,prev_forced_t+1))")
	} else if track.Kind == KindVideo {
		args = append(args, "-map", "0:v:0", "-c:v", "copy")
		if track.SourceCodec == "hevc" {
			args = append(args, "-tag:v", "hvc1")
		}
	} else {
		args = append(args, "-map", "0:a:"+strconv.Itoa(track.AudioIndex))
		switch track.Codec {
		case CodecFlac:
			args = append(args, "-af", "asetnsamples=n=4096:p=0", "-c:a", "flac")
		case CodecAac:
			args = append(args, "-af", "aformat=channel_layouts=5.1|stereo|mono", "-c:a", "aac",
				"-b:a", strconv.Itoa(track.BitrateKbps)+"k")
		default:
			args = append(args, "-c:a", "copy")
			if track.SourceCodec == "aac" {
				args = append(args, "-bsf:a", "aac_adtstoasc")
			}
		}
	}
	return append(args,
		"-avoid_negative_ts", "disabled",
		"-f", "mp4",
		"-movflags", "+frag_keyframe+delay_moov+default_base_moof+frag_discont",
		"-frag_duration", "1000000",
		"pipe:1")
}

// videoFilter hạ fps bằng cách bỏ bớt frame chứ không dùng bộ lọc fps, vì bộ lọc đó đặt lại timestamp: frame còn lại phải
// giữ PTS gốc. Mỗi ô 1/MaxFps giây lấy một frame; 0,25 đẩy ranh giới ô ra khỏi chỗ frame rơi khi fps chia hết.
func videoFilter(track Track) string {
	filter := fmt.Sprintf("scale=-2:%d,format=yuv420p", track.Height)
	if track.MaxFps == 0 {
		return filter
	}
	return fmt.Sprintf("select='if(isnan(prev_selected_t),1,gt(floor(t*%[1]d+0.25),floor(prev_selected_t*%[1]d+0.25)))',%[2]s",
		track.MaxFps, filter)
}

// maxStderrBytes: đủ để đọc lý do lỗi, không để file hỏng làm log phình.
const maxStderrBytes = 4 << 10

type trackProcess struct {
	cmd    *exec.Cmd
	stdout io.ReadCloser
	stderr *tailBuffer
	cancel context.CancelFunc
	waited bool
}

// OpenTrack chạy ffmpeg và trả stdout của nó. Đọc tới hết mà ffmpeg báo lỗi thì Read trả lỗi đó thay cho io.EOF, để file
// hỏng giữa chừng không bị hiểu là hết phim. Huỷ ctx là SIGKILL: ffmpeg đang chờ ghi pipe đầy không chết vì SIGTERM.
func OpenTrack(ctx context.Context, ffmpeg string, track Track, path string, seekMs int64) (io.ReadCloser, error) {
	if ffmpeg == "" {
		ffmpeg = "ffmpeg"
	}
	ctx, cancel := context.WithCancel(ctx)
	cmd := exec.CommandContext(ctx, ffmpeg, TrackArgs(track, path, seekMs)...)
	stderr := &tailBuffer{}
	cmd.Stderr = stderr
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		cancel()
		return nil, err
	}
	if err := cmd.Start(); err != nil {
		cancel()
		return nil, fmt.Errorf("chạy ffmpeg: %w", err)
	}
	return &trackProcess{cmd: cmd, stdout: stdout, stderr: stderr, cancel: cancel}, nil
}

func (p *trackProcess) Read(buf []byte) (int, error) {
	n, err := p.stdout.Read(buf)
	if err != io.EOF || p.waited {
		return n, err
	}
	p.waited = true
	if waitErr := p.cmd.Wait(); waitErr != nil {
		return n, fmt.Errorf("ffmpeg: %w (%s)", waitErr, strings.TrimSpace(p.stderr.String()))
	}
	return n, io.EOF
}

func (p *trackProcess) Close() error {
	p.cancel()
	if !p.waited {
		p.waited = true
		_ = p.cmd.Wait()
	}
	return nil
}

type tailBuffer struct{ bytes.Buffer }

func (b *tailBuffer) Write(data []byte) (int, error) {
	b.Buffer.Write(data)
	if extra := b.Len() - maxStderrBytes; extra > 0 {
		b.Next(extra)
	}
	return len(data), nil
}
