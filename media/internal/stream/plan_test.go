package stream

import "testing"

func TestPlayheadLeadsToTheDestinationBeforeTheCommandTakesEffect(t *testing.T) {
	anchor := Anchor{PositionMs: 60_000, AtServerMs: 5_000, Playing: true}
	cases := []struct {
		name            string
		anchor          Anchor
		nowMs, duration int64
		want            int64
	}{
		{"trước mốc", anchor, 4_000, 0, 60_000},
		{"sau mốc", anchor, 7_500, 0, 62_500},
		{"đang dừng", Anchor{PositionMs: 60_000, AtServerMs: 5_000}, 90_000, 0, 60_000},
		{"quá cuối phim", anchor, 70_000, 100_000, 99_999},
	}
	for _, c := range cases {
		if got := PlayheadAt(c.anchor, c.nowMs, c.duration); got != c.want {
			t.Errorf("%s: %d, cần %d", c.name, got, c.want)
		}
	}
}

func TestRunIsKeptOnlyWhileItCoversThePlayhead(t *testing.T) {
	span := RunSpan{HeldFromMs: 30_000, ProducedToMs: 90_000}
	finished := RunSpan{HeldFromMs: 30_000, ProducedToMs: 90_000, Finished: true}
	cases := []struct {
		name     string
		span     RunSpan
		playhead int64
		want     bool
	}{
		{"trong khoảng đang giữ", span, 45_000, true},
		{"seek lùi quá đoạn cũ nhất", span, 29_999, false},
		{"tạo chậm hơn playhead một chút", span, 90_000 + RunCatchUpMs, true},
		{"seek tới quá xa", span, 90_001 + RunCatchUpMs, false},
		{"đã tới hết phim", finished, 500_000, true},
	}
	for _, c := range cases {
		if got := KeepRun(c.span, c.playhead); got != c.want {
			t.Errorf("%s: %v, cần %v", c.name, got, c.want)
		}
	}
}
