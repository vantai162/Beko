package stream

import (
	"testing"
	"time"
)

var (
	original1080 = VariantSpec{
		Key:        VariantKey{SourceID: "s1", VideoHeight: 1080, VideoCodec: "h264", AudioTrackID: "a1", AudioCodec: "aac", AudioChannels: 2, HdrMode: "sdr"},
		Width:      1920,
		Height:     1080,
		Fps:        24,
		BitrateBps: 8_000_000,
		IsOriginal: true,
	}
	anyViewer = ViewerLimit{}
)

func fixedClock(start time.Time) func() time.Time {
	current := start
	return func() time.Time { return current }
}

func TestDeriveLadderNeverUpscalesAndKeepsOriginal(t *testing.T) {
	ladder := DeriveLadder(original1080, []VariantSpec{
		{Key: VariantKey{SourceID: "s1", VideoHeight: 2160, VideoCodec: "h264"}, Height: 2160, Fps: 24},
		{Key: VariantKey{SourceID: "s1", VideoHeight: 720, VideoCodec: "h264"}, Height: 720, Fps: 24},
		{Key: VariantKey{SourceID: "s1", VideoHeight: 720, VideoCodec: "h264"}, Height: 720, Fps: 24},
	})

	if ladder[0].Height != 1080 || !ladder[0].IsOriginal {
		t.Fatalf("Variant đầu tiên phải là Original 1080p, được %+v", ladder[0])
	}
	for _, spec := range ladder {
		if spec.Height > original1080.Height {
			t.Fatalf("có Variant cao hơn Original: %+v", spec)
		}
	}
	if len(ladder) != 2 {
		t.Fatalf("ladder = %d mức, muốn 2 (Original + 720p, mức 2160p bị hạ và mức trùng bị gộp): %+v", len(ladder), ladder)
	}
}

func TestClampToOriginalCapsFpsAndWidth(t *testing.T) {
	clamped := ClampToOriginal(original1080, VariantSpec{
		Key:    VariantKey{SourceID: "s1", VideoHeight: 720, VideoCodec: "h264"},
		Height: 720,
		Fps:    60,
	})
	if clamped.Fps != 24 {
		t.Fatalf("fps = %v, không được vượt fps Original 24", clamped.Fps)
	}
	if clamped.Width != 1280 {
		t.Fatalf("width = %d, muốn 1280 giữ tỉ lệ 16:9 với 720p", clamped.Width)
	}
}

func TestAcquireStartsThenReusesTheSameVariantForTwoViewers(t *testing.T) {
	registry := NewVariantRegistry(2, 15*time.Second, fixedClock(time.Unix(0, 0)))
	wanted := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 720, VideoCodec: "h264"}, Height: 720, Fps: 24}

	first := registry.Acquire("v1", original1080, wanted, anyViewer)
	second := registry.Acquire("v2", original1080, wanted, anyViewer)

	if first.Kind != AcquireStart || second.Kind != AcquireRunning {
		t.Fatalf("kinds = %v, %v; muốn start rồi running để hai Viewer chung một encoder", first.Kind, second.Kind)
	}
	if len(registry.Running()) != 1 {
		t.Fatalf("đang chạy %d Variant, muốn 1", len(registry.Running()))
	}
}

func TestAcquireSharesLowerVariantWhenSlotsAreFullAndNeverWaits(t *testing.T) {
	registry := NewVariantRegistry(1, 15*time.Second, fixedClock(time.Unix(0, 0)))
	low := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 480, VideoCodec: "h264"}, Height: 480, Fps: 24}
	high := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 1080, VideoCodec: "h264"}, Height: 1080, Fps: 24}

	if got := registry.Acquire("v1", original1080, low, anyViewer); got.Kind != AcquireStart {
		t.Fatalf("Viewer đầu: %v, muốn start", got.Kind)
	}
	decision := registry.Acquire("v2", original1080, high, anyViewer)

	if decision.Kind != AcquireShared {
		t.Fatalf("kind = %v, muốn shared khi hết slot", decision.Kind)
	}
	if decision.Variant.Height != 480 {
		t.Fatalf("chia sẻ mức %dp, muốn mức đang chạy 480p", decision.Variant.Height)
	}
	if decision.Reason == "" {
		t.Fatal("chia sẻ Variant phải kèm lý do")
	}
}

func TestAcquireNeverSharesAVariantTheViewerCannotDecode(t *testing.T) {
	registry := NewVariantRegistry(1, 15*time.Second, fixedClock(time.Unix(0, 0)))
	high := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 1080, VideoCodec: "h264"}, Height: 1080, Fps: 24}
	if got := registry.Acquire("v1", original1080, high, anyViewer); got.Kind != AcquireStart {
		t.Fatalf("Viewer đầu: %v, muốn start", got.Kind)
	}

	weak := ViewerLimit{MaxHeight: 720}
	decision := registry.Acquire("v2", original1080, high, weak)

	if decision.Kind != AcquireSkip {
		t.Fatalf("kind = %v, muốn skip: chỉ có 1080p đang chạy mà máy chỉ phát 720p", decision.Kind)
	}
	if decision.Reason == "" {
		t.Fatal("skip phải kèm lý do")
	}
}

func TestAcquireNeverReturnsAVariantAboveOriginal(t *testing.T) {
	registry := NewVariantRegistry(2, 15*time.Second, fixedClock(time.Unix(0, 0)))
	wanted := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 2160, VideoCodec: "h264"}, Height: 2160, Fps: 60}

	decision := registry.Acquire("v1", original1080, wanted, anyViewer)

	if decision.Variant.Height > original1080.Height {
		t.Fatalf("cấp %dp, cao hơn Original %dp", decision.Variant.Height, original1080.Height)
	}
	if decision.Variant.Fps > original1080.Fps {
		t.Fatalf("cấp %v fps, cao hơn Original %v", decision.Variant.Fps, original1080.Fps)
	}
}

func TestExpireStopsEncoderOnlyAfterGracePeriod(t *testing.T) {
	start := time.Unix(0, 0)
	current := start
	registry := NewVariantRegistry(1, 15*time.Second, func() time.Time { return current })
	wanted := VariantSpec{Key: VariantKey{SourceID: "s1", VideoHeight: 720, VideoCodec: "h264"}, Height: 720, Fps: 24}

	registry.Acquire("v1", original1080, wanted, anyViewer)
	registry.Release("v1")

	current = start.Add(14 * time.Second)
	if stopped := registry.Expire(); len(stopped) != 0 {
		t.Fatalf("dừng encoder sau %v, còn trong grace period", stopped)
	}

	current = start.Add(15 * time.Second)
	if stopped := registry.Expire(); len(stopped) != 1 {
		t.Fatalf("hết grace period mà không dừng encoder: %v", stopped)
	}
	if len(registry.Running()) != 0 {
		t.Fatal("encoder vẫn chạy sau khi Expire")
	}
}
