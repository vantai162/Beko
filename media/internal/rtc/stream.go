package rtc

import (
	"context"
	"fmt"
	"os"
	"time"
)

// StreamVariant phát một file H.264 Annex-B đã mã hoá một lần theo nhịp wall-clock của mốc PTS.
// Mọi Viewer gắn vào layer này nhận cùng một chuỗi gói RTP, không mã hoá lại theo người.
func (b *Broadcaster) StreamVariant(ctx context.Context, layerID, path string, startWallMS int64) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	frames := SplitAnnexBFrames(data)
	if len(frames) == 0 {
		return fmt.Errorf("layer %s không có frame H.264", layerID)
	}
	// Tốc độ phát mặc định 30 fps (lựa chọn UX; variant 24/60 fps sẽ được truyền fps khi ingest hoàn chỉnh).
	frameStep := time.Duration(1000/DefaultStreamFps) * time.Millisecond
	for i, frame := range frames {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		pts := startWallMS + int64(i)*frameStep.Milliseconds()
		if _, err := b.SendVideo(layerID, RTPFrame{PTSMS: pts, Payload: frame.Payload, Keyframe: frame.Keyframe}); err != nil {
			return err
		}
		wait := time.Until(time.UnixMilli(pts + frameStep.Milliseconds()))
		if wait > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(wait):
			}
		}
	}
	return nil
}

// StreamOpusStereo phát một file Ogg Opus stereo đã mã hoá một lần theo nhịp PTS (granule 48 kHz).
func (b *Broadcaster) StreamOpusStereo(ctx context.Context, path string, startWallMS int64) error {
	data, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	packets, err := ParseOggOpusPages(data)
	if err != nil {
		return err
	}
	for _, p := range packets {
		if ctx.Err() != nil {
			return ctx.Err()
		}
		pts := startWallMS + p.PTSMS
		if err := b.SendAudio(RTPFrame{PTSMS: pts, Payload: p.Payload}); err != nil {
			return err
		}
		wait := time.Until(time.UnixMilli(pts))
		if wait > 0 {
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(wait):
			}
		}
	}
	return nil
}
