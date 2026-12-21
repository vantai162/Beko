package analysis

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"slices"
	"strconv"
	"strings"
)

// Tools là hai chương trình ngoài; lấy từ env để triển khai khác đi được mà không sửa code.
type Tools struct {
	FFprobe string
	FFmpeg  string
}

// DefaultTools đọc từ biến môi trường, mặc định tên chương trình trong PATH.
func DefaultTools(getenv func(string) string) Tools {
	tools := Tools{FFprobe: "ffprobe", FFmpeg: "ffmpeg"}
	if value := getenv("BEKO_FFPROBE"); value != "" {
		tools.FFprobe = value
	}
	if value := getenv("BEKO_FFMPEG"); value != "" {
		tools.FFmpeg = value
	}
	return tools
}

// ErrNoVideo: file không có track hình. Không phải lỗi phân tích, chỉ là không có gì để kết luận fps.
var ErrNoVideo = errors.New("không có track hình")

type ffprobeOutput struct {
	Streams []struct {
		CodecType    string `json:"codec_type"`
		CodecName    string `json:"codec_name"`
		Width        int    `json:"width"`
		Height       int    `json:"height"`
		PixFmt       string `json:"pix_fmt"`
		RFrameRate   string `json:"r_frame_rate"`
		AvgFrameRate string `json:"avg_frame_rate"`
		FieldOrder   string `json:"field_order"`
		Channels     int    `json:"channels"`
		BitRate      string `json:"bit_rate"`
		Tags         struct {
			Language string `json:"language"`
		} `json:"tags"`
		ColorTransfer string `json:"color_transfer"`
	} `json:"streams"`
	Format struct {
		FormatName string `json:"format_name"`
		Duration   string `json:"duration"`
	} `json:"format"`
}

// ReadMetadata là tầng A: một lệnh ffprobe, đọc những gì container tự khai.
func ReadMetadata(ctx context.Context, tools Tools, path string) (Metadata, error) {
	cmd := exec.CommandContext(ctx, tools.FFprobe,
		"-v", "error",
		"-show_entries", "stream=codec_type,codec_name,width,height,pix_fmt,r_frame_rate,avg_frame_rate,field_order,channels,bit_rate,color_transfer:stream_tags=language:format=format_name,duration",
		"-of", "json", path)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return Metadata{}, fmt.Errorf("ffprobe %s: %w (%s)", path, err, strings.TrimSpace(stderr.String()))
	}
	var parsed ffprobeOutput
	if err := json.Unmarshal(out, &parsed); err != nil {
		return Metadata{}, fmt.Errorf("đọc JSON của ffprobe: %w", err)
	}

	meta := Metadata{FormatName: parsed.Format.FormatName}
	if seconds, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil {
		meta.DurationMs = int64(seconds * 1000)
	}
	for _, stream := range parsed.Streams {
		switch stream.CodecType {
		case "video":
			if meta.Video != nil {
				continue // chỉ track hình đầu tiên (track bìa, không phải ảnh đính kèm)
			}
			hdr := "sdr"
			switch stream.ColorTransfer {
			case "smpte2084", "arib-std-b67":
				hdr = "hdr10"
			}
			if strings.Contains(strings.ToLower(stream.CodecName), "dovi") {
				hdr = "dolbyVision"
			}
			bitrate, _ := strconv.ParseInt(stream.BitRate, 10, 64)
			meta.Video = &VideoInfo{
				Codec:      stream.CodecName,
				Width:      stream.Width,
				Height:     stream.Height,
				PixFmt:     stream.PixFmt,
				Hdr:        hdr,
				Interlaced: stream.FieldOrder != "" && stream.FieldOrder != "progressive",
				BitrateBps: bitrate,
			}
			meta.RFrameRate = stream.RFrameRate
			meta.AvgFrameRate = stream.AvgFrameRate
			meta.FieldOrder = stream.FieldOrder
		case "audio":
			meta.Audio = append(meta.Audio, AudioInfo{
				Codec:    stream.CodecName,
				Channels: stream.Channels,
				Language: stream.Tags.Language,
			})
		case "subtitle":
			meta.Subtitles = append(meta.Subtitles, SubtitleInfo{
				Codec:    stream.CodecName,
				Language: stream.Tags.Language,
			})
		}
	}
	if meta.Video == nil {
		return meta, ErrNoVideo
	}
	return meta, nil
}

// ReadPts là tầng B: đọc PTS của toàn bộ frame hình rồi tính các khoảng cách.
func ReadPts(ctx context.Context, tools Tools, path string) (PtsSample, error) {
	cmd := exec.CommandContext(ctx, tools.FFprobe,
		"-v", "error",
		"-select_streams", "v:0",
		"-show_entries", "frame=pts_time",
		"-of", "csv=p=0", path)
	out, err := cmd.Output()
	if err != nil {
		return PtsSample{}, fmt.Errorf("ffprobe pts %s: %w", path, err)
	}

	var pts []float64
	for _, line := range strings.Split(string(out), "\n") {
		line = strings.TrimSpace(strings.Trim(line, ","))
		if line == "" {
			continue
		}
		if value, err := strconv.ParseFloat(line, 64); err == nil {
			pts = append(pts, value)
		}
	}
	if len(pts) < 2 {
		return PtsSample{}, fmt.Errorf("không đủ PTS để đo fps (%d frame)", len(pts))
	}
	intervals := make([]float64, 0, len(pts)-1)
	for i := 1; i < len(pts); i++ {
		intervals = append(intervals, pts[i]-pts[i-1])
	}
	slices.Sort(intervals)
	return PtsSample{FirstPtsS: pts[0], LastPtsS: pts[len(pts)-1], Count: len(pts), IntervalsS: intervals}, nil
}

// ReadIdet là tầng C: giải mã toàn bộ video qua filter idet và đếm frame có field lặp.
func ReadIdet(ctx context.Context, tools Tools, path string) (IdetSample, error) {
	cmd := exec.CommandContext(ctx, tools.FFmpeg,
		"-hide_banner", "-nostats", "-i", path, "-map", "0:v:0", "-vf", "idet", "-f", "null", "-")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	_ = cmd.Run() // idet ghi thống kê ra stderr; exit code không quan trọng vì "-f null" luôn thành công
	// Dòng cuối cùng có dạng: "Multi frame detection: TFF: 71 BFF: 0 Progressive: 19 Undetermined: 0"
	text := stderr.String()
	index := strings.LastIndex(text, "Multi frame detection:")
	if index < 0 {
		return IdetSample{}, fmt.Errorf("ffmpeg idet không in thống kê cho %s", path)
	}
	counts := map[string]int{}
	tokens := strings.Fields(text[index+len("Multi frame detection:"):])
	for i := 0; i+1 < len(tokens); i += 2 {
		if value, err := strconv.Atoi(tokens[i+1]); err == nil {
			counts[strings.TrimSuffix(tokens[i], ":")] = value
		}
	}
	frames := counts["TFF"] + counts["BFF"] + counts["Progressive"] + counts["Undetermined"]
	return IdetSample{Frames: frames, RepeatedFields: counts["TFF"] + counts["BFF"]}, nil
}

// Run chạy đủ ba tầng theo thuật toán §5.1 và trả Result. options quyết định có chạy tầng C cho mọi file không.
func Run(ctx context.Context, tools Tools, path string, bitrateHeavyBps int64, forceIdet bool) (Result, error) {
	meta, err := ReadMetadata(ctx, tools, path)
	if err != nil && !errors.Is(err, ErrNoVideo) {
		return Result{}, err
	}
	input := Input{Metadata: meta, ForceIdet: forceIdet, BitrateHeavyBps: bitrateHeavyBps}
	if meta.Video == nil {
		return Decide(input), nil
	}

	pts, err := ReadPts(ctx, tools, path)
	if err == nil {
		input.Pts = &pts
	}

	claimed := ParseRational(meta.RFrameRate)
	if claimed == 0 {
		claimed = ParseRational(meta.AvgFrameRate)
	}
	measured := 0.0
	if input.Pts != nil {
		measured = measuredFps(*input.Pts)
	}
	if needsIdet(meta, claimed, measured, forceIdet) {
		if idet, err := ReadIdet(ctx, tools, path); err == nil {
			input.Idet = &idet
		}
	}
	return Decide(input), nil
}
