package rtc

import (
	"context"
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"

	"github.com/vantai162/Beko/media/internal/playout"
)

// IngestConfig mô tả nguồn Media File và các Variant cần fan-out (mã hoá một lần cho mỗi layer).
type IngestConfig struct {
	FFmpeg   string
	Path     string
	AudioIdx int
	Layers   []LayerInfo
	// AudioBitrateKbps chọn một trong playout.OpusStereoLevels (0 = High 256 kbit/s).
	AudioBitrateKbps int
}

// OpusBitrate chọn mức hợp lệ gần nhất không vượt mức xin (Degrade then Skip đổi mức âm thanh).
func OpusBitrate(wantKbps int) int {
	if wantKbps <= 0 {
		return playout.OpusStereoHighBitrateKbps
	}
	chosen := playout.OpusStereoLowBitrateKbps
	for _, level := range playout.OpusStereoLevels {
		if level <= wantKbps {
			chosen = level
			break
		}
	}
	return chosen
}

// IngestArgs tạo lệnh ffmpeg đọc file một lần: xuất các luồng H.264 Annex-B theo từng Variant
// và một luồng Opus stereo 48 kHz / 20 ms. Không đụng tới container/fMP4 của Client Playback.
func IngestArgs(cfg IngestConfig) ([]string, error) {
	if cfg.Path == "" {
		return nil, errors.New("thiếu đường dẫn Media File")
	}
	if len(cfg.Layers) == 0 {
		return nil, errors.New("cần ít nhất một Variant để fan-out")
	}
	ffmpeg := cfg.FFmpeg
	if ffmpeg == "" {
		ffmpeg = "ffmpeg"
	}
	args := []string{"-v", "error", "-nostdin", "-i", cfg.Path}
	for range cfg.Layers {
		args = append(args, "-map", "0:v:0")
	}
	args = append(args, "-map", fmt.Sprintf("0:a:%d", cfg.AudioIdx))

	for i, layer := range cfg.Layers {
		filter := fmt.Sprintf("scale=-2:%d,format=yuv420p", layer.Height)
		if layer.MaxFps > 0 {
			filter = fmt.Sprintf("fps=%d,%s", layer.MaxFps, filter)
		}
		bitrate := layer.Bitrate
		if bitrate <= 0 {
			bitrate = 2500
		}
		gop := layer.KeyframeStep
		if gop <= 0 {
			gop = KeyframeIntervalFrames
		}
		args = append(args,
			"-filter:v:"+strconv.Itoa(i), filter,
			"-c:v:"+strconv.Itoa(i), "libx264", "-preset:v:"+strconv.Itoa(i), "veryfast",
			"-tune:v:"+strconv.Itoa(i), "zerolatency", "-bf:v:"+strconv.Itoa(i), "0",
			"-g:v:"+strconv.Itoa(i), strconv.Itoa(gop),
			"-b:v:"+strconv.Itoa(i), strconv.Itoa(bitrate)+"k",
			"-f:v:"+strconv.Itoa(i), "h264")
	}
	args = append(args,
		"-ac", strconv.Itoa(playout.OpusChannelsStereo), "-ar", strconv.Itoa(playout.OpusClockRateHz),
		"-c:a", "libopus", "-b:a", strconv.Itoa(OpusBitrate(cfg.AudioBitrateKbps))+"k",
		"-frame_duration", strconv.Itoa(playout.OpusFrameDurationMs),
		"-f:a", "ogg", "pipe:1")
	return args, nil
}

// AnnexBFrame là một frame NAL đầy đủ tách được từ luồng H.264 Annex-B (có SPS/PPS ở đầu keyframe).
type AnnexBFrame struct {
	Payload  []byte
	Keyframe bool
}

// SplitAnnexBFrames tách luồng H.264 Annex-B thành từng Access Unit theo mã bắt đầu 00 00 01 / 00 00 00 01.
// Keyframe là AU có NAL type 5 (IDR) hoặc chứa SPS (type 7), nên đổi layer an toàn tại đây.
func SplitAnnexBFrames(data []byte) []AnnexBFrame {
	starts := annexBStarts(data)
	if len(starts) == 0 {
		return nil
	}
	frames := make([]AnnexBFrame, 0, len(starts))
	for i, pos := range starts {
		end := len(data)
		if i+1 < len(starts) {
			end = starts[i+1]
		}
		nal := data[pos:end]
		typ := nalType(nal)
		if typ == 7 || typ == 8 {
			// SPS/PPS đi cùng IDR tiếp theo trong cùng AU: gộp vào frame hiện tại nếu chưa có.
			if len(frames) > 0 && len(frames[len(frames)-1].Payload) > 0 {
				frames[len(frames)-1].Payload = append(frames[len(frames)-1].Payload, nal...)
				if typ == 7 {
					frames[len(frames)-1].Keyframe = true
				}
				continue
			}
		}
		frames = append(frames, AnnexBFrame{Payload: nal, Keyframe: typ == 5 || typ == 7})
	}
	return frames
}

func annexBStarts(data []byte) []int {
	var out []int
	for i := 0; i+3 < len(data); i++ {
		if data[i] == 0 && data[i+1] == 0 && data[i+2] == 1 {
			out = append(out, i)
			i += 2
		}
	}
	return out
}

func nalType(nal []byte) byte {
	for i := 0; i+3 < len(nal); i++ {
		if (nal[i] == 0 && nal[i+1] == 0 && nal[i+2] == 1) || (i+4 < len(nal) && nal[i] == 0 && nal[i+1] == 0 && nal[i+2] == 0 && nal[i+3] == 1) {
			offset := i + 3
			if i+4 < len(nal) && nal[i+2] == 0 {
				offset = i + 4
			}
			return nal[offset] & 0x1f
		}
	}
	return 0
}

// OggOpusPacket đọc một gói Opus từ trang Ogg (RFC 3533) để đẩy thẳng vào RTP mà không decode lại.
type OggOpusPacket struct {
	PTSMS   int64
	Payload []byte
}

// ParseOggOpusPages tách các gói Opus theo GranulePosition (48 kHz) từ luồng Ogg.
// Trả lỗi nếu header không phải OggOpus; bỏ qua trang header (granule = 0).
func ParseOggOpusPages(data []byte) ([]OggOpusPacket, error) {
	if len(data) < 27 || string(data[:4]) != "OggS" {
		return nil, errors.New("luồng âm thanh không phải Ogg")
	}
	var out []OggOpusPacket
	for pos := 0; pos+27 <= len(data); {
		if string(data[pos:pos+4]) != "OggS" {
			return nil, fmt.Errorf("trang Ogg hỏng tại byte %d", pos)
		}
		granule := int64(binary.LittleEndian.Uint64(data[pos+6 : pos+14]))
		segments := int(data[pos+26])
		table := data[pos+27 : pos+27+segments]
		bodyStart := pos + 27 + segments
		bodyEnd := bodyStart
		for _, n := range table {
			bodyEnd += int(n)
		}
		if bodyEnd > len(data) {
			return nil, errors.New("trang Ogg bị cắt")
		}
		if granule > 0 && bodyEnd > bodyStart {
			// Một trang Ogg Opus thường chứa đúng một gói; dùng bảng segment để xác định ranh giới nếu có.
			offset := bodyStart
			if len(table) > 0 {
				for _, n := range table {
					offset += int(n)
					if n < 255 {
						break
					}
				}
			} else {
				offset = bodyEnd
			}
			if offset <= bodyEnd {
				ptsMS := granule * 1000 / playout.OpusClockRateHz
				out = append(out, OggOpusPacket{PTSMS: ptsMS, Payload: append([]byte(nil), data[bodyStart:offset]...)})
			}
		}
		pos = bodyEnd
	}
	return out, nil
}

// EncodeVariants mã hoá một lần cho mỗi Variant (H.264 tensor stream + Opus stereo 48 kHz) ra thư mục đích.
// Các Channel độc lập: tổng số lần mã hoá = số Variant + 1 (audio), không nhân theo số Viewer.
func EncodeVariants(ctx context.Context, cfg IngestConfig, outDir string, ffmpeg string) ([]string, error) {
	if cfg.Path == "" || len(cfg.Layers) == 0 {
		return nil, errors.New("thiếu Media File hoặc Variant")
	}
	if ffmpeg == "" {
		ffmpeg = cfg.FFmpeg
	}
	if ffmpeg == "" {
		ffmpeg = "ffmpeg"
	}
	outputs := make([]string, 0, len(cfg.Layers)+1)
	for _, layer := range cfg.Layers {
		filter := VariantFilterFromHeight(layer.Height, layer.MaxFps) + ",format=yuv420p"
		bitrate := layer.Bitrate
		if bitrate <= 0 {
			bitrate = 2500
		}
		gop := layer.KeyframeStep
		if gop <= 0 {
			gop = KeyframeIntervalFrames
		}
		out := filepath.Join(outDir, layer.ID+".h264")
		args := []string{"-v", "error", "-nostdin", "-y", "-i", cfg.Path,
			"-map", "0:v:0", "-vf", filter,
			"-c:v", "libx264", "-preset", "veryfast", "-tune", "zerolatency",
			"-bf", "0", "-g", strconv.Itoa(gop), "-b:v", strconv.Itoa(bitrate) + "k",
			"-f", "h264", out}
		if err := exec.CommandContext(ctx, ffmpeg, args...).Run(); err != nil {
			return outputs, fmt.Errorf("mã hoá layer %s: %w", layer.ID, err)
		}
		outputs = append(outputs, out)
	}
	audioOut := filepath.Join(outDir, "audio.opus")
	args := []string{"-v", "error", "-nostdin", "-y", "-i", cfg.Path,
		"-map", fmt.Sprintf("0:a:%d", cfg.AudioIdx),
		"-ac", strconv.Itoa(playout.OpusChannelsStereo), "-ar", strconv.Itoa(playout.OpusClockRateHz),
		"-c:a", "libopus", "-b:a", strconv.Itoa(OpusBitrate(cfg.AudioBitrateKbps)) + "k",
		"-frame_duration", strconv.Itoa(playout.OpusFrameDurationMs),
		"-f", "ogg", audioOut}
	if err := exec.CommandContext(ctx, ffmpeg, args...).Run(); err != nil {
		return outputs, fmt.Errorf("mã hoá Opus stereo: %w", err)
	}
	return append(outputs, audioOut), nil
}

// StartLayerStream đọc một luồng H.264 Annex-B hoặc Ogg Opus từ ffmpeg/stdin và đẩy vào Broadcaster.
// Mỗi layer/audio chỉ được đọc một lần, bất kể số Viewer (tối đa MaxViewers).
func StartLayerStream(ctx context.Context, r io.Reader, layerID string, basePTSMS int64, isAudio bool, b *Broadcaster) error {
	data, err := io.ReadAll(r)
	if err != nil {
		return err
	}
	if isAudio {
		packets, perr := ParseOggOpusPages(data)
		if perr != nil {
			return perr
		}
		for _, p := range packets {
			if err := b.SendAudio(RTPFrame{PTSMS: basePTSMS + p.PTSMS, Payload: p.Payload}); err != nil {
				return err
			}
		}
		return nil
	}
	for _, frame := range SplitAnnexBFrames(data) {
		if _, err := b.SendVideo(layerID, RTPFrame{PTSMS: basePTSMS, Payload: frame.Payload, Keyframe: frame.Keyframe}); err != nil {
			return err
		}
	}
	return nil
}

// VariantFilterFromHeight trả filter ffmpeg tương ứng với một layer (dùng khi tạo variant lưu sẵn).
func VariantFilterFromHeight(height, maxFps int) string {
	filter := fmt.Sprintf("scale=-2:%d", height)
	if maxFps > 0 {
		filter = fmt.Sprintf("fps=%d,%s", maxFps, filter)
	}
	return strings.TrimSpace(filter)
}
