// Package encode tạo Variant bằng tiến trình ngoài (ffmpeg/GStreamer).

package encode

import (
	"testing"
)

// Ước tính phải tái hiện đúng con số đã suy ra trong docs/research/transcode-variants.md [M1][M2]: phim 2 giờ ở 720p
// tốn ~0,73 GB và ~9 phút với libx264, ~1,62 GB và ~6,4 phút với NVENC.
func TestEstimatePreEncodeReproducesMeasuredMovieNumbers(t *testing.T) {
	const twoHoursMs = 2 * 60 * 60 * 1000

	cpu := EstimatePreEncode(twoHoursMs, 720, 1080, BackendCpu, 1)
	if got, want := float64(cpu.OutputBytes)/1_000_000_000.0, 0.73; got < want-0.05 || got > want+0.05 {
		t.Errorf("libx264 dung lượng = %.2f GB, muốn ~%.2f GB", got, want)
	}
	if got, want := cpu.EncodeMs/60_000, int64(9); got < want-1 || got > want+1 {
		t.Errorf("libx264 thời gian = %d phút, muốn ~%d phút", got, want)
	}

	nvenc := EstimatePreEncode(twoHoursMs, 720, 1080, BackendNvenc, 1)
	if got, want := float64(nvenc.OutputBytes)/1_000_000_000.0, 1.62; got < want-0.1 || got > want+0.1 {
		t.Errorf("nvenc dung lượng = %.2f GB, muốn ~%.2f GB", got, want)
	}
	if nvenc.EncodeMs >= cpu.EncodeMs {
		t.Errorf("nvenc (%d ms) phải nhanh hơn libx264 (%d ms)", nvenc.EncodeMs, cpu.EncodeMs)
	}
}

// Không upscale: xin mức cao hơn Original thì bị hạ về Original và nói ra (quality.md mục 4).
func TestEstimatePreEncodeNeverUpscales(t *testing.T) {
	const durationMs = 60_000
	capped := EstimatePreEncode(durationMs, 2160, 1080, BackendCpu, 1)
	atOriginal := EstimatePreEncode(durationMs, 1080, 1080, BackendCpu, 1)

	if !capped.Capped {
		t.Fatal("xin 2160p từ nguồn 1080p phải bị hạ, Capped phải là true")
	}
	if capped.OutputBytes != atOriginal.OutputBytes || capped.EncodeMs != atOriginal.EncodeMs {
		t.Errorf("hạ về Original = %+v, muốn bằng %+v", capped, atOriginal)
	}
	if EstimatePreEncode(durationMs, 720, 1080, BackendCpu, 1).Capped {
		t.Error("mức dưới Original không bị coi là hạ")
	}
}

// Dung lượng và thời gian tỷ lệ với diện tích điểm ảnh và thời lượng, không có con số ảo.
func TestEstimatePreEncodeScalesWithPixelsAndDuration(t *testing.T) {
	base := EstimatePreEncode(60_000, 720, 1080, BackendCpu, 1)
	longer := EstimatePreEncode(120_000, 720, 1080, BackendCpu, 1)
	higher := EstimatePreEncode(60_000, 1080, 1080, BackendCpu, 1)

	if longer.EncodeMs < base.EncodeMs*2-1 || longer.EncodeMs > base.EncodeMs*2+1 {
		t.Errorf("gấp đôi thời lượng phải gấp đôi thời gian: %d vs %d", longer.EncodeMs, base.EncodeMs)
	}
	if higher.EncodeMs <= base.EncodeMs {
		t.Errorf("1080p phải lâu hơn 720p: %d vs %d", higher.EncodeMs, base.EncodeMs)
	}
	if EstimatePreEncode(0, 720, 1080, BackendCpu, 1) != (Estimate{}) {
		t.Error("không có thời lượng thì không có ước tính")
	}
}

// Chạy nhiều luồng cùng lúc không nhân tuyến tính thông lượng, đặc biệt trên CPU ([M4]).
func TestConcurrencyFactorIsBelowLinearAndCpuWorst(t *testing.T) {
	cpu := ConcurrencyFactor(BackendCpu, 4)
	nvenc := ConcurrencyFactor(BackendNvenc, 4)

	if cpu != 1.17 {
		t.Errorf("CPU 4 luồng = %v, muốn 1,17 ([M4])", cpu)
	}
	if nvenc != 1.58 {
		t.Errorf("NVENC 4 luồng = %v, muốn 1,58 ([M4])", nvenc)
	}
	if cpu >= 4 {
		t.Error("không được giả định tuyến tính")
	}
	if ConcurrencyFactor(BackendCpu, 1) != 1 {
		t.Error("một luồng là mốc 1")
	}
}
