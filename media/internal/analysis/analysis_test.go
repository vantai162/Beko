package analysis

import (
	"math"
	"slices"
	"strings"
	"testing"
)

// ptsFromIntervals dựng PtsSample từ các khoảng cách (giây).
func ptsFromIntervals(intervals ...float64) *PtsSample {
	first := 0.0
	total := 0.0
	for _, interval := range intervals {
		total += interval
	}
	sorted := slices.Clone(intervals)
	slices.Sort(sorted)
	return &PtsSample{FirstPtsS: first, LastPtsS: total, Count: len(intervals) + 1, IntervalsS: sorted}
}

func hasWarning(result Result, kind WarningKind) bool {
	return slices.ContainsFunc(result.Warnings, func(w Warning) bool { return w.Kind == kind })
}

func TestParseRational(t *testing.T) {
	cases := map[string]float64{"24000/1001": 23.976, "24": 24, "30000/1001": 29.970, "": 0, "abc": 0}
	for input, want := range cases {
		if got := ParseRational(input); math.Abs(got-want) > 0.001 {
			t.Errorf("ParseRational(%q) = %v, want %v", input, got, want)
		}
	}
}

// Đáp án bộ file #50: file CFR thì không VFR; timebase MKV 1/1000 làm khoảng PTS xen kẽ 41/42 ms vẫn phải coi là CFR.
func TestDecideCfrWithTimebaseJitterIsNotVfr(t *testing.T) {
	intervals := make([]float64, 0, 100)
	for i := 0; i < 100; i++ {
		if i%2 == 0 {
			intervals = append(intervals, 0.041)
		} else {
			intervals = append(intervals, 0.042)
		}
	}
	result := Decide(Input{
		Metadata: Metadata{FormatName: "matroska,webm", RFrameRate: "24000/1001", FieldOrder: "progressive"},
		Pts:      ptsFromIntervals(intervals...),
	})
	if result.Fps.Kind != FpsCFR {
		t.Fatalf("kind = %s, want cfr (làm tròn timebase không phải VFR)", result.Fps.Kind)
	}
	if math.Abs(result.Fps.TrueFps-24.1) > 1 {
		t.Fatalf("trueFps = %v, want ~24", result.Fps.TrueFps)
	}
}

// File VFR thật (#50): khoảng PTS lệch hẳn trung vị ở hơn 5% số frame.
func TestDecideDetectsVfr(t *testing.T) {
	intervals := []float64{}
	for i := 0; i < 90; i++ {
		intervals = append(intervals, 1.0/23.976)
	}
	for i := 0; i < 10; i++ {
		intervals = append(intervals, 1.0/10)
	}
	result := Decide(Input{
		Metadata: Metadata{FormatName: "mp4", RFrameRate: "24000/1001"},
		Pts:      ptsFromIntervals(intervals...),
	})
	if result.Fps.Kind != FpsVFR {
		t.Fatalf("kind = %s, want vfr", result.Fps.Kind)
	}
	if !hasWarning(result, WarnVFR) {
		t.Fatal("thiếu cảnh báo VFR")
	}
}

// File telecine (#50): container khai 29.97, idet thấy phần lớn frame có field lặp -> fps thật 23.976.
func TestDecideTelecineUsesIdetAndReportsTrueFps(t *testing.T) {
	result := Decide(Input{
		Metadata: Metadata{
			FormatName: "matroska,webm",
			RFrameRate: "30000/1001",
			FieldOrder: "tt",
			Video:      &VideoInfo{Codec: "h264", Width: 1920, Height: 1080, Hdr: "sdr"},
		},
		Pts:  ptsFromIntervals(1.0/29.97, 1.0/29.97, 1.0/29.97, 1.0/29.97),
		Idet: &IdetSample{Frames: 90, RepeatedFields: 71},
	})
	if result.Fps.Kind != FpsTelecine {
		t.Fatalf("kind = %s, want telecine", result.Fps.Kind)
	}
	if result.Fps.Tier != TierIdet {
		t.Fatalf("tier = %s, want idet", result.Fps.Tier)
	}
	if math.Abs(result.Fps.TrueFps-23.976) > 0.05 {
		t.Fatalf("trueFps = %v, want ~23.976 (29.97 × 4/5)", result.Fps.TrueFps)
	}
	if !hasWarning(result, WarnTelecine) {
		t.Fatalf("warnings = %v, want telecine", result.Warnings)
	}
}

// Không có idet: vẫn phải báo lệch giữa fps khai và fps đo, không được im lặng tin container.
func TestDecideClaimMismatchWithoutIdet(t *testing.T) {
	result := Decide(Input{
		Metadata: Metadata{FormatName: "mpegts", RFrameRate: "30000/1001", FieldOrder: "bb"},
		Pts:      ptsFromIntervals(1.0/25, 1.0/25, 1.0/25),
	})
	if !hasWarning(result, WarnClaimMismatch) {
		t.Fatalf("warnings = %v, want claimMismatch", result.Warnings)
	}
	if result.Fps.Kind == FpsTelecine {
		t.Fatal("không được kết luận telecine khi chưa chạy idet")
	}
}

func TestDecideHighAndUnusualFps(t *testing.T) {
	high := Decide(Input{Metadata: Metadata{FormatName: "mp4", RFrameRate: "60"}, Pts: ptsFromIntervals(1.0/60, 1.0/60)})
	if !hasWarning(high, WarnHighFps) {
		t.Fatalf("warnings = %v, want highFps", high.Warnings)
	}
	odd := Decide(Input{Metadata: Metadata{FormatName: "mp4", RFrameRate: "17"}, Pts: ptsFromIntervals(1.0/17, 1.0/17)})
	if !hasWarning(odd, WarnUnusualFps) {
		t.Fatalf("warnings = %v, want unusualFps", odd.Warnings)
	}
	standard := Decide(Input{Metadata: Metadata{FormatName: "mp4", RFrameRate: "24"}, Pts: ptsFromIntervals(1.0/24, 1.0/24)})
	if hasWarning(standard, WarnUnusualFps) {
		t.Fatal("24 fps là giá trị chuẩn, không được cảnh báo fps lạ")
	}
}

func TestDecideHdrDolbyVisionInterlacedAndBitrate(t *testing.T) {
	result := Decide(Input{
		Metadata: Metadata{
			FormatName: "matroska,webm",
			RFrameRate: "24000/1001",
			FieldOrder: "tt",
			Video:      &VideoInfo{Codec: "hevc", Hdr: "dolbyVision", Interlaced: true, BitrateBps: 80_000_000},
		},
		Pts:             ptsFromIntervals(1.0/23.976, 1.0/23.976),
		BitrateHeavyBps: 40_000_000,
	})
	for _, kind := range []WarningKind{WarnDolbyVision, WarnInterlaced, WarnHeavyBitrate} {
		if !hasWarning(result, kind) {
			t.Fatalf("warnings = %v, want %s", result.Warnings, kind)
		}
	}
}

func TestDecideHdr10(t *testing.T) {
	result := Decide(Input{
		Metadata: Metadata{FormatName: "mp4", RFrameRate: "24", Video: &VideoInfo{Hdr: "hdr10"}},
		Pts:      ptsFromIntervals(1.0/24, 1.0/24),
	})
	if !hasWarning(result, WarnHDR) {
		t.Fatalf("warnings = %v, want hdr", result.Warnings)
	}
}

func TestDecideNoVideo(t *testing.T) {
	result := Decide(Input{Metadata: Metadata{FormatName: "mp3", Audio: []AudioInfo{{Codec: "mp3", Channels: 2}}}})
	if !hasWarning(result, WarnNoVideo) {
		t.Fatalf("warnings = %v, want noVideo", result.Warnings)
	}
	if result.Video != nil {
		t.Fatal("không có hình thì Video phải nil")
	}
}

// Cùng Input luôn cho cùng Result (hàm thuần) và cảnh báo được sắp ổn định.
func TestDecideIsDeterministicAndSorted(t *testing.T) {
	input := Input{
		Metadata: Metadata{FormatName: "mkv", RFrameRate: "30000/1001", FieldOrder: "tt", Video: &VideoInfo{Hdr: "hdr10"}},
		Pts:      ptsFromIntervals(1.0/29.97, 1.0/29.97, 1.0/29.97),
		Idet:     &IdetSample{Frames: 10, RepeatedFields: 8},
	}
	first := Decide(input)
	second := Decide(input)
	if len(first.Warnings) != len(second.Warnings) {
		t.Fatalf("số cảnh báo khác nhau giữa hai lần chạy: %v vs %v", first.Warnings, second.Warnings)
	}
	for i := range first.Warnings {
		if first.Warnings[i] != second.Warnings[i] {
			t.Fatalf("cảnh báo khác nhau ở vị trí %d: %v vs %v", i, first.Warnings[i], second.Warnings[i])
		}
	}
	if !slices.IsSortedFunc(first.Warnings, func(a, b Warning) int { return strings.Compare(string(a.Kind), string(b.Kind)) }) {
		t.Fatalf("cảnh báo chưa được sắp: %v", first.Warnings)
	}
}

func TestNeedsIdet(t *testing.T) {
	cases := []struct {
		name     string
		meta     Metadata
		claimed  float64
		measured float64
		force    bool
		want     bool
	}{
		{"cfr bình thường", Metadata{FieldOrder: "progressive"}, 23.976, 23.976, false, false},
		{"interlace", Metadata{FieldOrder: "tt"}, 23.976, 23.976, false, true},
		{"29.97", Metadata{FieldOrder: "progressive"}, 29.97, 29.97, false, true},
		{"59.94", Metadata{FieldOrder: "progressive"}, 59.94, 59.94, false, true},
		{"khai sai", Metadata{FieldOrder: "progressive"}, 30, 25, false, true},
		{"ép chạy", Metadata{FieldOrder: "progressive"}, 24, 24, true, true},
	}
	for _, c := range cases {
		if got := needsIdet(c.meta, c.claimed, c.measured, c.force); got != c.want {
			t.Errorf("%s: needsIdet = %v, want %v", c.name, got, c.want)
		}
	}
}
