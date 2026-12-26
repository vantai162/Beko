// Package analysis đọc một Media File và trả về những gì Host cần biết trước khi phát: fps thật, VFR, telecine,
// HDR, track, và các cảnh báo chi phí (#55). Thuật toán dò fps theo tầng A → B → C của docs/research/
// media-analysis-fps.md (§5.1 D, #53). Phần quyết định là hàm thuần (Decide), phần chạy ffprobe/ffmpeg nằm ở probe.go.
package analysis

import (
	"fmt"
	"math"
	"sort"
)

// Ngưỡng có nguồn: docs/research/media-analysis-fps.md §8 (#53), đo trên bộ file test #50.
const (
	// FpsVfrOutlierTolerance: dưới ngưỡng này chỉ là làm tròn timebase (MKV 1/1000 làm khoảng PTS nhảy 41/42 ms).
	FpsVfrOutlierTolerance = 0.10
	// FpsVfrMinFraction: tỉ lệ khoảng PTS lệch quá tolerance để coi là VFR thật (đo được 50% ở file VFR, 0% ở CFR).
	FpsVfrMinFraction = 0.05
	// FpsTelecineFieldRatio: tỉ lệ frame có field lặp từ idet để nghi ngờ telecine hoặc interlaced thật (đo 79% ở telecine, 100% ở 29.97i/25i, 0% ở progressive).
	FpsTelecineFieldRatio = 0.50
	// FpsPullupMinRemovedRatio: tỉ lệ frame bị pullup bỏ để xác nhận 2:3 pulldown (telecine bỏ ~20%+, interlaced thật chỉ bỏ ~1–2% ở biên lookahead).
	FpsPullupMinRemovedRatio = 0.12
	// FpsClaimMismatchRatio: lệch giữa fps file khai và fps đo được để cảnh báo "container khai sai".
	FpsClaimMismatchRatio = 0.01
	// FpsHighThreshold: mốc cảnh báo chi phí giải mã (lựa chọn UX).
	FpsHighThreshold = 50.0
	// FpsMatchTolerance: dung sai khi so và làm tròn về danh sách fps chuẩn (23.976 với 24 cách nhau 0.024 nên tách rạch ròi).
	FpsMatchTolerance = 0.01
	// PtsLongFileThresholdMs: file dài hơn 2 phút sẽ lấy mẫu PTS theo cửa sổ thay vì quét toàn bộ packet (lựa chọn UX).
	PtsLongFileThresholdMs int64 = 120_000
	// PtsSampleWindowS: độ dài mỗi cửa sổ lấy mẫu PTS cho file dài (giây; lựa chọn UX).
	PtsSampleWindowS = 20
	// IdetMaxFrames: giới hạn số frame giải mã cho tầng C (idet + pullup; ~10 s ở 29.97 fps, đủ 60 chu kỳ 2:3).
	IdetMaxFrames = 300
)

// FpsStandardList là các fps phổ biến của phim/truyền hình.
var FpsStandardList = []float64{23.976, 24, 25, 29.97, 30, 50, 59.94, 60}

// FpsKind phân loại nội dung theo nhịp frame.
type FpsKind string

const (
	FpsCFR        FpsKind = "cfr"
	FpsVFR        FpsKind = "vfr"
	FpsTelecine   FpsKind = "telecine"
	FpsInterlaced FpsKind = "interlaced"
)

// Tier cho biết đã phải chạy tới bước nào (A rẻ nhất, C đắt nhất).
type Tier string

const (
	TierMetadata Tier = "metadata"
	TierPts      Tier = "pts"
	TierIdet     Tier = "idet"
)

// WarningKind là một cảnh báo chi phí hiện cạnh file trong library (quality.md mục 13).
type WarningKind string

const (
	WarnTelecine      WarningKind = "telecine"
	WarnVFR           WarningKind = "vfr"
	WarnHighFps       WarningKind = "highFps"
	WarnUnusualFps    WarningKind = "unusualFps"
	WarnClaimMismatch WarningKind = "claimMismatch"
	WarnHDR           WarningKind = "hdr"
	WarnInterlaced    WarningKind = "interlaced"
	WarnDolbyVision   WarningKind = "dolbyVision"
	WarnHeavyBitrate  WarningKind = "heavyBitrate"
	WarnManyAudioTrks WarningKind = "manyAudioTracks"
	WarnNoVideo       WarningKind = "noVideo"
)

// Warning là một cảnh báo kèm lý do cụ thể; UI hiện cả hai, không ẩn.
type Warning struct {
	Kind   WarningKind `json:"kind"`
	Detail string      `json:"detail"`
}

// VideoInfo mô tả track hình.
type VideoInfo struct {
	Codec      string `json:"codec"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	PixFmt     string `json:"pixFmt"`
	Hdr        string `json:"hdr"`
	Interlaced bool   `json:"interlaced"`
	BitrateBps int64  `json:"bitrateBps"`
	// Profile và Level như ffprobe trả ("High 10", 41): web dựng chuỗi codecs= thật từ đây.
	Profile string `json:"profile"`
	Level   int    `json:"level"`
}

// AudioInfo mô tả một track âm thanh.
type AudioInfo struct {
	Codec    string `json:"codec"`
	Channels int    `json:"channels"`
	Language string `json:"language"`
}

// SubtitleInfo mô tả một track phụ đề.
type SubtitleInfo struct {
	Codec    string `json:"codec"`
	Language string `json:"language"`
}

// Fps là kết luận về nhịp frame: fps thật, fps file khai, loại, và tầng đã chạy tới.
type Fps struct {
	TrueFps    float64 `json:"trueFps"`
	ClaimedFps float64 `json:"claimedFps"`
	Kind       FpsKind `json:"kind"`
	Tier       Tier    `json:"tier"`
	FieldOrder string  `json:"fieldOrder"`
	// Số frame đã xét và số frame telecine thấy được (chỉ có nghĩa khi Tier = idet).
	FramesAnalyzed int `json:"framesAnalyzed"`
	TelecineFrames int `json:"telecineFrames"`
}

// Result là toàn bộ kết quả Media Analysis của một file.
type Result struct {
	DurationMs  int64          `json:"durationMs"`
	StartTimeMs int64          `json:"startTimeMs"`
	FormatName  string         `json:"formatName"`
	Fps         Fps            `json:"fps"`
	Video       *VideoInfo     `json:"video"`
	Audio       []AudioInfo    `json:"audio"`
	Subtitles   []SubtitleInfo `json:"subtitles"`
	Warnings    []Warning      `json:"warnings"`
}

// Metadata là tầng A: những gì container tự khai.
type Metadata struct {
	FormatName string
	DurationMs int64
	// StartTimeMs là start_time của container; khác 0 thì không Direct Play được (docs/research/media-delivery.md mục 7).
	StartTimeMs int64
	Video       *VideoInfo
	Audio       []AudioInfo
	Subtitles   []SubtitleInfo
	// RFrameRate và AvgFrameRate là chuỗi hữu tỉ như ffprobe trả ("24000/1001"); rỗng nếu không có.
	RFrameRate   string
	AvgFrameRate string
	FieldOrder   string
}

// PtsSample là tầng B: kết quả phân tích PTS từng frame.
type PtsSample struct {
	FirstPtsS float64
	LastPtsS  float64
	Count     int
	// IntervalsS là khoảng cách giữa các PTS liên tiếp, đã sắp xếp tăng dần.
	IntervalsS []float64
}

// IdetSample là tầng C: kết quả của filter idet kết hợp pullup để phân biệt 2:3 telecine với video interlaced thật.
type IdetSample struct {
	Frames             int
	RepeatedFields     int
	PullupInputFrames  int
	PullupOutputFrames int
}

// Input gom ba tầng; nil nghĩa là tầng đó chưa chạy.
type Input struct {
	Metadata Metadata
	Pts      *PtsSample
	Idet     *IdetSample
	// ForceIdet: chạy idet cho mọi file (tuỳ chọn trong §6 của media-analysis-fps.md).
	ForceIdet bool
	// BitrateHeavyBps: ngưỡng cảnh báo bitrate nặng (lựa chọn UX của instance, 0 là không cảnh báo).
	BitrateHeavyBps int64
}

// ParseRational đổi "24000/1001" hay "24" thành số thực; trả 0 khi không đọc được.
func ParseRational(value string) float64 {
	var num, den float64
	if _, err := fmt.Sscanf(value, "%g/%g", &num, &den); err == nil && den != 0 {
		return num / den
	}
	if _, err := fmt.Sscanf(value, "%g", &num); err == nil {
		return num
	}
	return 0
}

// medianOf trả trung vị của slice đã sắp xếp.
func medianOf(sorted []float64) float64 {
	if len(sorted) == 0 {
		return 0
	}
	mid := len(sorted) / 2
	if len(sorted)%2 == 1 {
		return sorted[mid]
	}
	return (sorted[mid-1] + sorted[mid]) / 2
}

// measuredFps tính fps từ PTS đầu/cuối và số frame.
func measuredFps(pts PtsSample) float64 {
	if pts.Count < 2 || pts.LastPtsS <= pts.FirstPtsS {
		return 0
	}
	return float64(pts.Count-1) / (pts.LastPtsS - pts.FirstPtsS)
}

// isVfr áp ngưỡng tương đối: hơn FpsVfrMinFraction số khoảng lệch quá FpsVfrOutlierTolerance so với trung vị.
func isVfr(pts PtsSample) bool {
	if len(pts.IntervalsS) == 0 {
		return false
	}
	median := medianOf(pts.IntervalsS)
	if median <= 0 {
		return false
	}
	outliers := 0
	for _, interval := range pts.IntervalsS {
		if math.Abs(interval-median)/median > FpsVfrOutlierTolerance {
			outliers++
		}
	}
	return float64(outliers)/float64(len(pts.IntervalsS)) > FpsVfrMinFraction
}

// snapToStandardFps làm tròn fps về chuẩn danh định gần nhất nếu nằm trong FpsMatchTolerance.
func snapToStandardFps(fps float64) float64 {
	best := fps
	bestDiff := FpsMatchTolerance + 1
	for _, standard := range FpsStandardList {
		diff := math.Abs(fps - standard)
		if diff <= FpsMatchTolerance && diff < bestDiff {
			best = standard
			bestDiff = diff
		}
	}
	return best
}

// nearStandardFps cho biết fps có khớp một giá trị chuẩn trong FpsMatchTolerance không.
func nearStandardFps(fps float64) bool {
	for _, standard := range FpsStandardList {
		if math.Abs(fps-standard) <= FpsMatchTolerance {
			return true
		}
	}
	return false
}

// needsIdet là bước 3 của thuật toán §5.1: chỉ giải mã toàn bộ video khi có dấu hiệu telecine/interlace.
func needsIdet(meta Metadata, claimed, measured float64, force bool) bool {
	if force {
		return true
	}
	if meta.FieldOrder != "" && meta.FieldOrder != "progressive" {
		return true
	}
	// 29.97 và 59.94 là hai fps phổ biến của telecine từ 23.976/29.97.
	if math.Abs(claimed-29.97) < 0.05 || math.Abs(claimed-59.94) < 0.05 {
		return true
	}
	if claimed > 0 && measured > 0 && math.Abs(claimed-measured)/measured > FpsClaimMismatchRatio {
		return true
	}
	return false
}

// Decide là toàn bộ luật của Media Analysis: kết luận fps thật theo tầng đã chạy, rồi sinh cảnh báo chi phí.
// Hàm thuần: cùng Input luôn cho cùng Result, nên test được không cần ffprobe.
func Decide(in Input) Result {
	meta := in.Metadata
	claimed := ParseRational(meta.RFrameRate)
	if claimed == 0 {
		claimed = ParseRational(meta.AvgFrameRate)
	}
	measured := 0.0
	kind := FpsCFR
	tier := TierMetadata
	if in.Pts != nil {
		measured = measuredFps(*in.Pts)
		tier = TierPts
		if isVfr(*in.Pts) {
			kind = FpsVFR
		}
	}

	trueFps := measured
	if trueFps == 0 {
		trueFps = claimed
	}
	telecineFrames := 0
	framesAnalyzed := 0
	if in.Idet != nil {
		tier = TierIdet
		framesAnalyzed = in.Idet.Frames
		telecineFrames = in.Idet.RepeatedFields
		if in.Idet.Frames > 0 && float64(in.Idet.RepeatedFields)/float64(in.Idet.Frames) > FpsTelecineFieldRatio {
			pullupRemoved := 0.0
			if in.Idet.PullupInputFrames > 0 && in.Idet.PullupInputFrames >= in.Idet.PullupOutputFrames {
				pullupRemoved = float64(in.Idet.PullupInputFrames-in.Idet.PullupOutputFrames) / float64(in.Idet.PullupInputFrames)
			}
			if in.Idet.PullupInputFrames > 0 && pullupRemoved >= FpsPullupMinRemovedRatio {
				kind = FpsTelecine
				// 2:3 pulldown từ 23.976 cho ra 29.97: chỉ nhân 4/5 khi pullup xác nhận có bỏ frame lặp.
				if measured > 0 {
					trueFps = measured * 4 / 5
				}
			} else {
				// Video interlaced thật (29.97i/25i): giữ nguyên fps đo được, không nhân 4/5.
				kind = FpsInterlaced
			}
		}
	}

	if kind != FpsVFR && trueFps > 0 {
		trueFps = snapToStandardFps(trueFps)
	}

	warnings := buildWarnings(meta, in, claimed, measured, trueFps, kind)

	return Result{
		DurationMs:  meta.DurationMs,
		StartTimeMs: meta.StartTimeMs,
		FormatName:  meta.FormatName,
		Fps: Fps{
			TrueFps:        round(trueFps, 3),
			ClaimedFps:     round(claimed, 3),
			Kind:           kind,
			Tier:           tier,
			FieldOrder:     meta.FieldOrder,
			FramesAnalyzed: framesAnalyzed,
			TelecineFrames: telecineFrames,
		},
		Video:     meta.Video,
		Audio:     meta.Audio,
		Subtitles: meta.Subtitles,
		Warnings:  warnings,
	}
}

func round(value float64, digits int) float64 {
	scale := math.Pow(10, float64(digits))
	return math.Round(value*scale) / scale
}

// buildWarnings sinh cảnh báo theo bảng §5.2 của media-analysis-fps.md, mỗi cái kèm lý do cụ thể.
func buildWarnings(meta Metadata, in Input, claimed, measured, trueFps float64, kind FpsKind) []Warning {
	warnings := []Warning{}
	add := func(k WarningKind, format string, args ...any) {
		warnings = append(warnings, Warning{Kind: k, Detail: fmt.Sprintf(format, args...)})
	}

	if meta.Video == nil {
		add(WarnNoVideo, "File không có track hình: không xem được hình, chỉ nghe được âm thanh.")
	} else {
		switch meta.Video.Hdr {
		case "hdr10", "hlg":
			add(WarnHDR, "HDR %s: máy không hiểu HDR sẽ phải tone-map, tốn CPU/GPU khi phát.", meta.Video.Hdr)
		case "dolbyVision":
			add(WarnDolbyVision, "Dolby Vision: không trình duyệt nào phát được, luôn phải mã hoá lại.")
		}
		if meta.Video.Interlaced && kind != FpsTelecine && kind != FpsInterlaced {
			add(WarnInterlaced, "Video interlaced (%s): mặc định Beko chỉ cảnh báo, không tự động khử interlace khi phát.", nonEmpty(meta.FieldOrder, "field_order lạ"))
		}
		if in.BitrateHeavyBps > 0 && meta.Video.BitrateBps > in.BitrateHeavyBps {
			add(WarnHeavyBitrate, "Bitrate hình %.1f Mbit/s, vượt ngưỡng %d Mbit/s: nặng cho mạng Viewer.",
				float64(meta.Video.BitrateBps)/1e6, in.BitrateHeavyBps/1e6)
		}
	}

	switch kind {
	case FpsTelecine:
		add(WarnTelecine, "Telecine (2:3 pulldown): nội dung thật là %.3f fps nhưng file khai %.3f fps; mặc định Beko chỉ cảnh báo, không tự động khử pulldown khi phát.",
			trueFps, claimed)
	case FpsInterlaced:
		add(WarnInterlaced, "Video interlaced thật (%.3f fps, %s): mặc định Beko chỉ cảnh báo, không tự động khử interlace khi phát.",
			trueFps, nonEmpty(meta.FieldOrder, "field_order lạ"))
	case FpsVFR:
		add(WarnVFR, "VFR: các frame không cách đều nhau, playhead và đồng bộ frame không dựa được vào một fps cố định.")
	}

	if trueFps >= FpsHighThreshold {
		add(WarnHighFps, "fps cao (%.3f): gấp đôi khối lượng giải mã so với 24/25 fps, máy yếu rớt frame sớm hơn.", trueFps)
	} else if trueFps > 0 && !nearStandardFps(trueFps) {
		add(WarnUnusualFps, "fps lạ (%.3f): không khớp giá trị chuẩn nào, có thể container khai sai hoặc nội dung quay tay; nhịp có thể không khớp màn hình.",
			trueFps)
	}

	if claimed > 0 && measured > 0 && math.Abs(claimed-measured)/measured > FpsClaimMismatchRatio {
		add(WarnClaimMismatch, "Container khai %.3f fps nhưng đo được %.3f fps: nhãn chất lượng sẽ khác con số trong tên file.",
			claimed, measured)
	}

	if len(meta.Audio) > 4 {
		add(WarnManyAudioTrks, "%d track âm thanh: mỗi track thêm một chỗ giải mã, chọn track nào thì chỉ track đó tốn máy.", len(meta.Audio))
	}

	sort.SliceStable(warnings, func(i, j int) bool { return warnings[i].Kind < warnings[j].Kind })
	return warnings
}

func nonEmpty(value, fallback string) string {
	if value != "" {
		return value
	}
	return fallback
}
