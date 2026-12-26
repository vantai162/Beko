package api

// Contract coordinator → media server cho Remux và Transcode (#47, docs/adr/0003); đổi cùng
// server/Beko.Server/Contracts/MediaPlaybackContracts.cs.

// PlaybackState là body của PUT /v1/playback/{roomId}: trạng thái mong muốn của một Room.
type PlaybackState struct {
	// Revision cũ hơn bản đang giữ bị bỏ qua.
	Revision int64 `json:"revision"`
	// Seq là số thứ tự lệnh phát mới nhất đã tính vào Anchor.
	Seq    int64           `json:"seq"`
	Source PlaybackSource  `json:"source"`
	Anchor PlaybackAnchor  `json:"anchor"`
	Tracks []PlaybackTrack `json:"tracks"`
}

type PlaybackSource struct {
	Path        string `json:"path"`
	FileKey     string `json:"fileKey"`
	StartTimeMs int64  `json:"startTimeMs"`
	DurationMs  int64  `json:"durationMs"`
}

type PlaybackAnchor struct {
	PositionMs int64 `json:"positionMs"`
	AtServerMs int64 `json:"atServerMs"`
	Playing    bool  `json:"playing"`
}

type PlaybackTrack struct {
	ID string `json:"id"`
	// Kind: video | audio. Codec: copy | flac | aac | h264.
	Kind            string `json:"kind"`
	Codec           string `json:"codec"`
	SourceCodec     string `json:"sourceCodec"`
	AudioTrackIndex int    `json:"audioTrackIndex"`
	BitrateKbps     int    `json:"bitrateKbps"`
	// Chỉ dùng khi Codec là h264; maxFps 0 là giữ mọi frame.
	Height int `json:"height"`
	MaxFps int `json:"maxFps"`
}

// Header kèm mỗi đoạn; coordinator chuyển nguyên cho trình duyệt (web/src/lib/contracts.ts).
const (
	headerRunID    = "Beko-Run-Id"
	headerSegment  = "Beko-Segment"
	headerStartMs  = "Beko-Start-Ms"
	headerEndMs    = "Beko-End-Ms"
	headerKeyframe = "Beko-Keyframe"
	// Có khi Transcode hình chạy chậm hơn thời gian thực.
	headerSlow = "Beko-Encode-Slow"
)
