package encode

import "math"

// Backend là bộ mã hoá dùng để tạo Variant.
type Backend string

const (
	BackendCpu   Backend = "libx264"
	BackendNvenc Backend = "h264_nvenc"
	BackendQsv   Backend = "h264_qsv"
)

// ReferenceHeight là mức đã đo; mọi ước tính quy về đây rồi nhân theo diện tích điểm ảnh.
const ReferenceHeight = 720

// Số đo gốc: docs/research/transcode-variants.md [M1][M2][M4] (nguồn 1080p, đầu ra 720p, máy đo một lần).

// ThroughputAt720p là số giây video mã hoá được mỗi giây khi chạy một luồng 720p ([M1][M2] source.mp4 52,2 s:
// 13,4× libx264, 18,8× nvenc, 20,1× qsv).
var ThroughputAt720p = map[Backend]float64{
	BackendCpu:   13.4,
	BackendNvenc: 18.8,
	BackendQsv:   20.1,
}

// OutputBytesPerSecondAt720p là dung lượng đầu ra mỗi giây nội dung ở 720p ([M1][M2] source.mp4 52,2 s:
// 5,31 MB libx264, 11,73 MB nvenc, 7,19 MB qsv; MB là con số ffmpeg in ra).
var OutputBytesPerSecondAt720p = map[Backend]float64{
	BackendCpu:   5_310_000 / 52.2,
	BackendNvenc: 11_730_000 / 52.2,
	BackendQsv:   7_190_000 / 52.2,
}

// concurrencyFactor là thông lượng tổng khi chạy nhiều luồng cùng lúc chia cho thông lượng một luồng ([M4]): CPU
// bão hoà ngay từ 1–2 luồng nên 4 luồng chỉ nhanh hơn 1,17×, còn NVENC gần tuyến tính (1,58×).
var concurrencyFactor = map[Backend]map[int]float64{
	BackendCpu:   {1: 1.0, 2: 1.12, 4: 1.17},
	BackendNvenc: {1: 1.0, 2: 1.43, 4: 1.58},
	BackendQsv:   {1: 1.0, 2: 1.16, 4: 1.06},
}

// Throughput mỗi giây của một backend; backend lạ coi như CPU để không chia cho 0.
func Throughput(backend Backend) float64 {
	if value, ok := ThroughputAt720p[backend]; ok {
		return value
	}
	return ThroughputAt720p[BackendCpu]
}

// ConcurrencyFactor là mức tăng thông lượng khi chạy slots luồng cùng lúc, lấy mốc đo lớn nhất không vượt slots.
func ConcurrencyFactor(backend Backend, slots int) float64 {
	table, ok := concurrencyFactor[backend]
	if !ok {
		table = concurrencyFactor[BackendCpu]
	}
	if slots <= 1 {
		return table[1]
	}
	best := table[1]
	for measured, factor := range table {
		if measured <= slots && measured > 1 && factor > 0 {
			best = math.Max(best, factor)
		}
	}
	return best
}

// Estimate là ước tính cho một mức tạo trước: dung lượng đầu ra và thời gian mã hoá.
type Estimate struct {
	OutputBytes int64
	EncodeMs    int64
	// Capped: mức xin cao hơn Original nên bị hạ về Original (không upscale, quality.md mục 4).
	Capped bool
}

// EstimatePreEncode ước tính dung lượng và thời gian tạo trước một Variant. Diện tích điểm ảnh là yếu tố duy
// nhất được mô hình hoá (fps và độ phức tạp nội dung không); đây là ước tính từ [M1][M2][M4], không phải cam kết.
func EstimatePreEncode(durationMs int64, targetHeight, originalHeight int, backend Backend, slots int) Estimate {
	if durationMs <= 0 || targetHeight <= 0 {
		return Estimate{}
	}

	capped := false
	if originalHeight > 0 && targetHeight > originalHeight {
		targetHeight = originalHeight
		capped = true
	}

	seconds := float64(durationMs) / 1000
	pixelScale := math.Pow(float64(targetHeight)/ReferenceHeight, 2)

	outputBytesPerSecond, ok := OutputBytesPerSecondAt720p[backend]
	if !ok {
		outputBytesPerSecond = OutputBytesPerSecondAt720p[BackendCpu]
	}

	encodeSeconds := seconds * pixelScale / (Throughput(backend) * ConcurrencyFactor(backend, slots))

	return Estimate{
		OutputBytes: int64(seconds * outputBytesPerSecond * pixelScale),
		EncodeMs:    int64(math.Round(encodeSeconds * 1000)),
		Capped:      capped,
	}
}
