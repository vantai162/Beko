package stream

const (
	// Lựa chọn; xem lại theo dung lượng cache đo được (docs/research/media-delivery.md, Named constant).
	RunAheadMs  = 60_000
	RunBehindMs = 30_000
	// Lựa chọn: bằng GOP 1 s của bản Transcode hình; cũng đẩy phần đệm của AAC ra trước điểm phát.
	RunPrerollMs = 1_000
	// Lựa chọn: run tạo chậm hơn playhead tới chừng này vẫn để nó đuổi; bằng timeout mặc định của Wait for All. Nhỏ hơn
	// thời gian ra đoạn đầu trên ổ đĩa chậm thì run bị mở lại mãi.
	RunCatchUpMs = 15_000
	// Lựa chọn: file hỏng một chỗ thì thử lại, nhưng không chạy ffmpeg liên tục.
	RunRetryMs = 5_000
	// Lựa chọn: đủ dài để thời gian ra đoạn đầu (tới 3,3 s với nguồn 4K, media-delivery.md mục 9) không bị hiểu là chậm.
	SlowEncodeAfterMs = 10_000
)

// Anchor là mốc playhead của Room (ADR 0001).
type Anchor struct {
	PositionMs int64
	AtServerMs int64
	Playing    bool
}

// PlayheadAt là vị trí Room lúc nowMs. Trước mốc của lệnh hẹn giờ thì trả luôn vị trí đích: lead của lệnh là để nạp trước.
func PlayheadAt(anchor Anchor, nowMs, durationMs int64) int64 {
	position := anchor.PositionMs
	if anchor.Playing {
		position += max(0, nowMs-anchor.AtServerMs)
	}
	if durationMs > 0 {
		position = min(position, durationMs-1)
	}
	return max(0, position)
}

// RunSpan là phần một EncodeRun đang phủ: từ đoạn cũ nhất còn giữ tới chỗ đã tạo xong.
type RunSpan struct {
	HeldFromMs   int64
	ProducedToMs int64
	Finished     bool
}

// KeepRun: playhead còn nằm trong hoặc ngay sau phần đang phủ thì giữ run, ngoài ra phải mở run mới.
func KeepRun(span RunSpan, playheadMs int64) bool {
	return playheadMs >= span.HeldFromMs && (span.Finished || playheadMs <= span.ProducedToMs+RunCatchUpMs)
}

// RunStartMs là điểm bắt đầu của run mới.
func RunStartMs(playheadMs int64) int64 { return max(0, playheadMs-RunPrerollMs) }

// paceWindow đo tốc độ mã hoá theo từng khoảng SlowEncodeAfterMs, để phần chạy nhanh lúc đầu không che lúc chậm về sau.
// activeMs không tính lúc bị hãm.
type paceWindow struct{ activeMs, producedMs int64 }

// slow trả về false ở ok khi khoảng đang đo chưa đủ dài.
func (w *paceWindow) slow(activeMs, producedMs int64) (slow, ok bool) {
	active, produced := activeMs-w.activeMs, producedMs-w.producedMs
	if active < SlowEncodeAfterMs {
		return false, false
	}
	*w = paceWindow{activeMs, producedMs}
	return produced < active, true
}

// ShouldProduce: ngừng đọc pipe khi đã đi trước đủ xa, ffmpeg tự dừng theo.
func ShouldProduce(producedToMs, playheadMs int64) bool { return producedToMs < playheadMs+RunAheadMs }
