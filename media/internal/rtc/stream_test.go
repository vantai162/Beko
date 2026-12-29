package rtc

import (
	"testing"
)

func TestPlayheadPositionAtAndAbsCaptureTime(t *testing.T) {
	p := Playhead{PositionMs: 10_000, AtServerMs: 1_700_000_010_000, Playing: true}
	if got := p.PositionAt(p.AtServerMs + 250); got != 10_250 {
		t.Fatalf("PositionAt = %d, muốn 10250", got)
	}

	wall := int64(1_700_000_000_000)
	ext := AbsCaptureTimeExtension(wall)
	if len(ext) != 7 {
		t.Fatalf("abs-capture-time dài %d, muốn 7", len(ext))
	}
	sec := uint32(ext[0])<<24 | uint32(ext[1])<<16 | uint32(ext[2])<<8 | uint32(ext[3])
	frac24 := uint32(ext[4])<<16 | uint32(ext[5])<<8 | uint32(ext[6])
	gotMS := int64(sec-ntpEpochOffsetSeconds)*1000 + int64(frac24)*1000/(1<<24)
	if gotMS != wall {
		t.Fatalf("AbsCaptureTimeExtension = %d, muốn %d", gotMS, wall)
	}
}

func TestNextPlaybackPTSFollowsPlayheadPauseAndSeek(t *testing.T) {
	now := int64(1_700_000_000_000)
	anchor := Playhead{PositionMs: 1000, AtServerMs: now, Playing: true}
	if got := nextPlaybackPTS(anchor, now, 0, 5000, 100); got != 1000 {
		t.Fatalf("PTS đầu = %d, muốn 1000", got)
	}
	if got := nextPlaybackPTS(anchor, now, 1000, 5000, 100); got != 1000 {
		t.Fatalf("PTS kế = %d, muốn 1000", got)
	}
	if got := nextPlaybackPTS(anchor, now+100, 1100, 5000, 100); got != 1100 {
		t.Fatalf("PTS sau 100 ms = %d, muốn 1100", got)
	}
	paused := Playhead{PositionMs: 1000, AtServerMs: now, Playing: false}
	if got := nextPlaybackPTS(paused, now, 1100, 5000, 100); got != -1 {
		t.Fatalf("pause phải dừng phát, được %d", got)
	}
	seek := Playhead{PositionMs: 3000, AtServerMs: now + 100, Playing: true}
	if got := nextPlaybackPTS(seek, now+100, 1100, 5000, 100); got != 3000 {
		t.Fatalf("seek phải nhảy tới 3000, được %d", got)
	}
}
