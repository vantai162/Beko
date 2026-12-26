package api

// Contract coordinator → media server cho Media Analysis (#55); đổi cùng
// server/Beko.Server/Contracts/MediaContracts.cs.
//
// Chạy phân tích là việc đắt (ffprobe toàn bộ index frame, có khi giải mã cả video), nên coordinator gửi đường dẫn
// file và nhận lại kết quả; coordinator tự lưu kết quả theo nội dung file để không hỏi lại khi file không đổi.

// AnalyzeRequest là body của POST /v1/analysis.
type AnalyzeRequest struct {
	Path string `json:"path"`
	// ForceIdet: chạy idet cho mọi file (tuỳ chọn "chạy idet cho mọi file" của media-analysis-fps.md §6).
	ForceIdet bool `json:"forceIdet"`
	// BitrateHeavyBps: ngưỡng cảnh báo bitrate nặng của instance; 0 là không cảnh báo.
	BitrateHeavyBps int64 `json:"bitrateHeavyBps"`
}

// FpsVerdict là kết luận về nhịp frame, chép từ analysis.Fps để api không lộ kiểu nội bộ ra contract.
type FpsVerdict struct {
	TrueFps        float64 `json:"trueFps"`
	ClaimedFps     float64 `json:"claimedFps"`
	Kind           string  `json:"kind"`
	Tier           string  `json:"tier"`
	FieldOrder     string  `json:"fieldOrder"`
	FramesAnalyzed int     `json:"framesAnalyzed"`
	TelecineFrames int     `json:"telecineFrames"`
}

// VideoTrack, AudioTrack, SubtitleTrack là track đọc được từ file.
type VideoTrack struct {
	Codec      string `json:"codec"`
	Width      int    `json:"width"`
	Height     int    `json:"height"`
	PixFmt     string `json:"pixFmt"`
	Hdr        string `json:"hdr"`
	Interlaced bool   `json:"interlaced"`
	BitrateBps int64  `json:"bitrateBps"`
	Profile    string `json:"profile"`
	Level      int    `json:"level"`
}

type AudioTrack struct {
	Codec    string `json:"codec"`
	Channels int    `json:"channels"`
	Language string `json:"language"`
}

type SubtitleTrack struct {
	Codec    string `json:"codec"`
	Language string `json:"language"`
}

// CostWarning là cảnh báo chi phí hiện cạnh file trong library; Detail nói vì sao, không ẩn.
type CostWarning struct {
	Kind   string `json:"kind"`
	Detail string `json:"detail"`
}

// AnalyzeResponse là kết quả Media Analysis của một file (GET /v1/analysis cũng trả type này).
type AnalyzeResponse struct {
	Path        string          `json:"path"`
	FormatName  string          `json:"formatName"`
	DurationMs  int64           `json:"durationMs"`
	StartTimeMs int64           `json:"startTimeMs"`
	Fps         FpsVerdict      `json:"fps"`
	Video       *VideoTrack     `json:"video"`
	Audio       []AudioTrack    `json:"audio"`
	Subtitles   []SubtitleTrack `json:"subtitles"`
	Warnings    []CostWarning   `json:"warnings"`
	// AnalyzedAtMs là lúc phân tích xong; coordinator dùng để biết kết quả còn mới hay không.
	AnalyzedAtMs int64 `json:"analyzedAtMs"`
	// Hai đầu vào đổi cách phân tích, để nơi lưu kết quả biết có dùng lại được không.
	ForceIdet       bool  `json:"forceIdet"`
	BitrateHeavyBps int64 `json:"bitrateHeavyBps"`
}
