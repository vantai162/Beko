package analysis

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"os/exec"
	"regexp"
	"slices"
	"strconv"
	"strings"
)

var frameCountPattern = regexp.MustCompile(`frame=\s*(\d+)`)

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
		Profile      string `json:"profile"`
		Level        int    `json:"level"`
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
		StartTime  string `json:"start_time"`
	} `json:"format"`
}

// ReadMetadata là tầng A: một lệnh ffprobe, đọc những gì container tự khai.
func ReadMetadata(ctx context.Context, tools Tools, path string) (Metadata, error) {
	cmd := exec.CommandContext(ctx, tools.FFprobe,
		"-v", "error",
		"-show_entries", "stream=codec_type,codec_name,profile,level,width,height,pix_fmt,r_frame_rate,avg_frame_rate,field_order,channels,bit_rate,color_transfer:stream_tags=language:format=format_name,duration,start_time",
		"-of", "json", path)
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return Metadata{}, fmt.Errorf("ffprobe %s: %w (%s)", path, err, strings.TrimSpace(stderr.String()))
	}
	return parseMetadata(out)
}

func parseMetadata(out []byte) (Metadata, error) {
	var parsed ffprobeOutput
	if err := json.Unmarshal(out, &parsed); err != nil {
		return Metadata{}, fmt.Errorf("đọc JSON của ffprobe: %w", err)
	}

	meta := Metadata{FormatName: parsed.Format.FormatName}
	if seconds, err := strconv.ParseFloat(parsed.Format.Duration, 64); err == nil {
		meta.DurationMs = int64(seconds * 1000)
	}
	if seconds, err := strconv.ParseFloat(parsed.Format.StartTime, 64); err == nil {
		meta.StartTimeMs = int64(math.Round(seconds * 1000))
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
				Profile:    stream.Profile,
				Level:      stream.Level,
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

func parsePtsLines(out string) []float64 {
	var pts []float64
	for _, line := range strings.Split(out, "\n") {
		line = strings.TrimSpace(strings.Trim(line, ","))
		if line == "" {
			continue
		}
		if value, err := strconv.ParseFloat(line, 64); err == nil {
			pts = append(pts, value)
		}
	}
	// packet=pts_time trả theo thứ tự decode (DTS); sắp tăng dần để về thứ tự hiển thị (PTS) cho stream có B-frame.
	slices.Sort(pts)
	return pts
}

func readPtsWindow(ctx context.Context, tools Tools, path string, readInterval string) ([]float64, error) {
	args := []string{
		"-v", "error",
		"-select_streams", "v:0",
		"-show_entries", "packet=pts_time",
		"-of", "csv=p=0",
	}
	if readInterval != "" {
		args = append(args, "-read_intervals", readInterval)
	}
	args = append(args, path)
	cmd := exec.CommandContext(ctx, tools.FFprobe, args...)
	out, err := cmd.Output()
	if err != nil {
		return nil, fmt.Errorf("ffprobe pts %s: %w", path, err)
	}
	return parsePtsLines(string(out)), nil
}

func sampleIntervalsForDuration(durationMs int64) []string {
	if durationMs <= PtsLongFileThresholdMs {
		return []string{""}
	}
	durationS := float64(durationMs) / 1000.0
	windowS := float64(PtsSampleWindowS)
	anchors := []float64{0.10, 0.50, 0.85}
	intervals := make([]string, 0, len(anchors))
	for _, ratio := range anchors {
		start := durationS * ratio
		if start+windowS > durationS {
			start = max(0, durationS-windowS)
		}
		intervals = append(intervals, fmt.Sprintf("%.2f%%+%d", start, PtsSampleWindowS))
	}
	return intervals
}

func buildPtsSample(windows [][]float64) (PtsSample, error) {
	var intervals []float64
	totalSteps := 0
	totalSpan := 0.0
	validWindows := 0
	var singleFirst, singleLast float64
	var singleCount int

	for _, pts := range windows {
		if len(pts) < 2 {
			continue
		}
		span := pts[len(pts)-1] - pts[0]
		if span <= 0 {
			continue
		}
		validWindows++
		singleFirst = pts[0]
		singleLast = pts[len(pts)-1]
		singleCount = len(pts)
		totalSteps += len(pts) - 1
		totalSpan += span
		for i := 1; i < len(pts); i++ {
			delta := pts[i] - pts[i-1]
			if delta > 0 {
				intervals = append(intervals, delta)
			}
		}
	}
	if totalSteps < 1 || len(intervals) == 0 {
		return PtsSample{}, fmt.Errorf("không đủ PTS để đo fps")
	}
	slices.Sort(intervals)
	if validWindows == 1 {
		return PtsSample{FirstPtsS: singleFirst, LastPtsS: singleLast, Count: singleCount, IntervalsS: intervals}, nil
	}
	return PtsSample{FirstPtsS: 0, LastPtsS: totalSpan, Count: totalSteps + 1, IntervalsS: intervals}, nil
}

// ReadPts là tầng B: đọc packet=pts_time từ index gói (không giải mã frame bằng CPU) rồi tính các khoảng cách.
func ReadPts(ctx context.Context, tools Tools, path string) (PtsSample, error) {
	return ReadPtsForDuration(ctx, tools, path, 0)
}

// ReadPtsForDuration lấy mẫu nhiều cửa sổ (-read_intervals) khi file dài hơn PtsLongFileThresholdMs.
func ReadPtsForDuration(ctx context.Context, tools Tools, path string, durationMs int64) (PtsSample, error) {
	specs := sampleIntervalsForDuration(durationMs)
	windows := make([][]float64, 0, len(specs))
	for _, spec := range specs {
		pts, err := readPtsWindow(ctx, tools, path, spec)
		if err != nil {
			return PtsSample{}, err
		}
		windows = append(windows, pts)
	}
	return buildPtsSample(windows)
}

func parseLastFrameCount(stderr string) int {
	matches := frameCountPattern.FindAllStringSubmatch(stderr, -1)
	if len(matches) == 0 {
		return 0
	}
	value, err := strconv.Atoi(matches[len(matches)-1][1])
	if err != nil {
		return 0
	}
	return value
}

// ReadIdet là tầng C: chạy idet giới hạn số frame; khi nghi interlace/telecine thì chạy thêm pullup với
// -fps_mode passthrough và lấy dòng frame= cuối cùng để tách telecine (2:3 pulldown) khỏi interlaced thật.
func ReadIdet(ctx context.Context, tools Tools, path string) (IdetSample, error) {
	idetFilter := fmt.Sprintf("trim=end_frame=%d,idet", IdetMaxFrames)
	cmd := exec.CommandContext(ctx, tools.FFmpeg,
		"-hide_banner", "-nostats", "-i", path, "-map", "0:v:0", "-vf", idetFilter, "-an", "-f", "null", "-")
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
	repeated := counts["TFF"] + counts["BFF"]
	sample := IdetSample{Frames: frames, RepeatedFields: repeated}

	if frames > 0 && float64(repeated)/float64(frames) > FpsTelecineFieldRatio {
		pullupFilter := fmt.Sprintf("trim=end_frame=%d,pullup", IdetMaxFrames)
		pullupCmd := exec.CommandContext(ctx, tools.FFmpeg,
			"-hide_banner", "-stats", "-i", path, "-map", "0:v:0", "-vf", pullupFilter,
			"-fps_mode", "passthrough", "-an", "-f", "null", "-")
		var pullupStderr bytes.Buffer
		pullupCmd.Stderr = &pullupStderr
		_ = pullupCmd.Run()
		if pulledFrames := parseLastFrameCount(pullupStderr.String()); pulledFrames > 0 {
			sample.PullupInputFrames = frames
			sample.PullupOutputFrames = pulledFrames
		}
	}
	return sample, nil
}

// Run chạy đủ ba tầng theo thuật toán §5.1 và trả Result. forceIdet quyết định có chạy tầng C cho mọi file không.
func Run(ctx context.Context, tools Tools, path string, bitrateHeavyBps int64, forceIdet bool) (Result, error) {
	meta, err := ReadMetadata(ctx, tools, path)
	if err != nil && !errors.Is(err, ErrNoVideo) {
		return Result{}, err
	}
	input := Input{Metadata: meta, ForceIdet: forceIdet, BitrateHeavyBps: bitrateHeavyBps}
	if meta.Video == nil {
		return Decide(input), nil
	}

	pts, err := ReadPtsForDuration(ctx, tools, path, meta.DurationMs)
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
