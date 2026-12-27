package main

import (
	"math"
	"testing"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
)

// simViewer mô phỏng Chrome: độ trễ jitter buffer thật = max(mức tối thiểu tự nhiên, mức yêu cầu), trượt tối đa 100 ms/s.
type simViewer struct {
	fixedMs, naturalMs, biasMs, actualMs float64
}

func (v *simViewer) step(requestedMs float64) {
	want := math.Max(v.naturalMs, requestedMs+v.biasMs)
	v.actualMs += clamp(want-v.actualMs, -50, 50)
}

func (v *simViewer) sample() LoopSample {
	return LoopSample{E2EMs: v.fixedMs + v.actualMs, ActualMs: v.actualMs, MinimumMs: v.naturalMs}
}

func TestPlayoutLoopConvergesWithoutOvershoot(t *testing.T) {
	v := &simViewer{fixedMs: 30, naturalMs: 20, biasMs: 7, actualMs: 20}
	loop := &PlayoutLoop{}
	const target = 380.0
	for i := 0; i < 40; i++ {
		v.step(loop.Step(target, v.sample()))
		if over := v.sample().E2EMs - target; over > 15 {
			t.Fatalf("vượt mục tiêu %.1f ms ở bước %d", over, i)
		}
	}
	if err := math.Abs(v.sample().E2EMs - target); err > PlayoutDeadZoneMs+1 {
		t.Fatalf("sai số xác lập %.1f ms", err)
	}
}

func TestPlayoutLoopDoesNotWindUpWhenTargetUnreachable(t *testing.T) {
	v := &simViewer{fixedMs: 200, naturalMs: 150, actualMs: 150}
	loop := &PlayoutLoop{}
	for i := 0; i < 60; i++ {
		v.step(loop.Step(300, v.sample()))
	}
	steps := 0
	for math.Abs(v.sample().E2EMs-400) > 10 {
		v.step(loop.Step(400, v.sample()))
		if steps++; steps > 10 {
			t.Fatalf("mất hơn 5 s để đáp ứng sau khi mục tiêu với tới được, e2e=%.1f", v.sample().E2EMs)
		}
	}
}

// Mạng chậm đột ngột: gói tới trễ làm cạn jitter buffer nhưng Chrome chưa dời lịch hiển thị, nên E2E đứng yên.
// Đo ở kịch bản step (#5): chặn mức yêu cầu theo đệm hiện có làm Viewer này đứng sớm hơn Room ~300 ms trong ~5 s.
func TestPlayoutLoopKeepsRisingWhenBufferDrains(t *testing.T) {
	loop := &PlayoutLoop{}
	loop.Step(180, LoopSample{E2EMs: 180, ActualMs: 150, MinimumMs: 10})
	prev := loop.requestedMs
	for i := 0; i < 8; i++ {
		got := loop.Step(500, LoopSample{E2EMs: 180, ActualMs: 10, MinimumMs: 10})
		if got < prev+PlayoutMaxStepMs-0.01 {
			t.Fatalf("bước %d: yêu cầu %.0f không tăng từ %.0f", i, got, prev)
		}
		prev = got
	}
}

func TestRoomTargetFollowsSlowestAndIgnoresUnreachable(t *testing.T) {
	now := time.Unix(1000, 0)
	r := NewRoomTarget(0, 40)
	r.Report("lan", 60, now)
	if got := r.Target(now); got != 100 {
		t.Fatalf("mục tiêu = %.0f, muốn 100", got)
	}
	r.Report("slow", 300, now)
	if got := r.Target(now); got != 340 {
		t.Fatalf("mục tiêu phải theo Viewer chậm nhất ngay: %.0f", got)
	}
	r.Report("stuck", 9000, now)
	if got := r.Target(now); got != 340 {
		t.Fatalf("Viewer vượt trần không được kéo cả Room: %.0f", got)
	}
}

func TestRoomTargetFallsSlowlyAfterHold(t *testing.T) {
	now := time.Unix(1000, 0)
	r := NewRoomTarget(0, 40)
	r.Report("a", 300, now)
	r.Target(now)
	for i := 0; i < 2*int(RoomTargetFallHold/time.Second)-1; i++ {
		now = now.Add(500 * time.Millisecond)
		r.Report("a", 100, now)
		if got := r.Target(now); got != 340 {
			t.Fatalf("mục tiêu giảm trước thời gian giữ: %.0f", got)
		}
	}
	for i := 0; i < 200; i++ {
		prev := r.Target(now)
		now = now.Add(500 * time.Millisecond)
		r.Report("a", 100, now)
		if drop := prev - r.Target(now); drop > RoomTargetFallMsPerSec/2+0.01 {
			t.Fatalf("giảm %.1f ms trong 0,5 s", drop)
		}
	}
	if got := r.Target(now); math.Abs(got-140) > RoomTargetFallSlackMs {
		t.Fatalf("mục tiêu cuối = %.0f, muốn gần 140", got)
	}
}

func TestPlayoutDelayInterceptorWritesPerViewerValue(t *testing.T) {
	value := &playoutDelayValue{}
	ic, _ := newPlayoutDelayFactory(value).NewInterceptor("")
	var got rtp.Header
	w := ic.BindLocalStream(&interceptor.StreamInfo{
		MimeType:            "video/H264",
		RTPHeaderExtensions: []interceptor.RTPHeaderExtension{{URI: PlayoutDelayURI, ID: 5}},
	}, interceptor.RTPWriterFunc(func(h *rtp.Header, _ []byte, _ interceptor.Attributes) (int, error) {
		got = *h
		return 0, nil
	}))

	_, _ = w.Write(&rtp.Header{Version: 2}, nil, nil)
	if got.GetExtension(5) != nil {
		t.Fatal("chưa có mục tiêu thì không được gắn extension")
	}
	value.Set(237)
	_, _ = w.Write(&rtp.Header{Version: 2}, nil, nil)
	var ext rtp.PlayoutDelayExtension
	if err := ext.Unmarshal(got.GetExtension(5)); err != nil {
		t.Fatal(err)
	}
	if ext.MinDelay != 24 || ext.MaxDelay != playoutDelayMaxUnits {
		t.Fatalf("extension = %+v", ext)
	}
}

func TestSequenceRewriterHidesTrackSwitch(t *testing.T) {
	ic, _ := (&seqRewriterFactory{}).NewInterceptor("")
	var out []uint16
	w := ic.BindLocalStream(&interceptor.StreamInfo{MimeType: "video/H264"},
		interceptor.RTPWriterFunc(func(h *rtp.Header, _ []byte, _ interceptor.Attributes) (int, error) {
			out = append(out, h.SequenceNumber)
			return 0, nil
		}))
	for _, in := range []uint16{65534, 65535, 0, 700, 701, 40} {
		_, _ = w.Write(&rtp.Header{SequenceNumber: in}, nil, nil)
	}
	for i := 1; i < len(out); i++ {
		if out[i] != out[i-1]+1 {
			t.Fatalf("sequence không liên tục: %v", out)
		}
	}
}
