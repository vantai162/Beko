package api

// Contract coordinator → media server cho tạo trước Variant (#57); đổi cùng
// server/Beko.Server/Contracts/MediaContracts.cs và web/src/lib/contracts.ts.
//
// Tạo trước là việc chạy nền: coordinator xếp việc, media server báo trạng thái. Không có Variant nào cao hơn
// Original (quality.md mục 4) và mọi lựa chọn đều nói ra hệ quả (quality.md mục 6).

// PreEncodeRequest là body của POST /v1/pre-encode.
type PreEncodeRequest struct {
	// JobID do coordinator sinh; media server dùng nó để báo lại trạng thái.
	JobID string `json:"jobId"`
	// Path là đường dẫn file thật trong thư mục media của instance.
	Path string `json:"path"`
	// TargetHeight là mức muốn tạo trước; cao hơn Original thì bị hạ (không upscale).
	TargetHeight int `json:"targetHeight"`
	// OriginalHeight là độ phân giải gốc; 0 là chưa biết.
	OriginalHeight int   `json:"originalHeight"`
	DurationMs     int64 `json:"durationMs"`
}

// PreEncodeResponse là ước tính trả ngay khi nhận việc, trước khi encode chạy.
type PreEncodeResponse struct {
	JobID                string `json:"jobId"`
	State                string `json:"state"`
	TargetHeight         int    `json:"targetHeight"`
	Capped               bool   `json:"capped"`
	EstimatedOutputBytes int64  `json:"estimatedOutputBytes"`
	EstimatedEncodeMs    int64  `json:"estimatedEncodeMs"`
	Backend              string `json:"backend"`
	// Reason nói vì sao không tạo được hoặc vì sao bị hạ, thay vì ẩn.
	Reason string `json:"reason"`
}

// PreEncodeStatus trả ở GET /v1/pre-encode/{jobId}.
type PreEncodeStatus struct {
	JobID      string `json:"jobId"`
	State      string `json:"state"`
	OutputPath string `json:"outputPath"`
	// Reason nói vì sao failed/cancelled.
	Reason string `json:"reason"`
}
