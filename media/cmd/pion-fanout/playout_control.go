// Prototype #5: Synchronized Playout cho Server Stream. Hai tầng: RoomTarget chọn độ trễ đầu-cuối chung của Room theo
// Viewer chậm nhất còn theo kịp, PlayoutLoop đưa từng Viewer về đúng độ trễ đó. Hai cơ chế tác động dùng chung luật:
// jitterBufferTarget (trình duyệt áp) và RTP header extension playout-delay (server ghi). Số đo và lý do chọn ngưỡng:
// docs/research/server-stream-sync.md.
package main

import (
	"math"
	"strings"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtp"
)

const (
	// PlayoutControlInterval: đủ ~15 frame ở 30 fps để lấy trung vị, khử nhiễu vsync ~15 ms p99 (#70).
	PlayoutControlInterval = 500 * time.Millisecond
	// PlayoutDeadZoneMs: dưới nửa chu kỳ quét màn hình 60 Hz, nhỏ hơn thì chỉ là nhiễu đo.
	PlayoutDeadZoneMs = 5.0
	// PlayoutLoopGain và PlayoutMaxStepMs: bước tối đa 80 ms/s theo LiveKit maxDelayChangePerSec (drift-and-resync.md).
	PlayoutLoopGain  = 0.5
	PlayoutMaxStepMs = 40.0
	// PlayoutWindupMs: mức yêu cầu không thấp hơn độ trễ thật của Chrome quá khoảng này.
	PlayoutWindupMs = 120.0
	// JitterBufferTargetMaxMs: trần của RTCRtpReceiver.jitterBufferTarget (W3C webrtc-extensions).
	JitterBufferTargetMaxMs = 4000.0

	// RoomTargetMarginMs: khoảng dư trên mức sàn của Viewer chậm nhất.
	RoomTargetMarginMs = 40.0
	// RoomTargetMaxMs: Viewer cần nhiều hơn mức này là Lagging Viewer, để Sync Policy xử lý thay vì kéo cả Room.
	RoomTargetMaxMs = 1000.0
	// RoomTargetFall*: hạ chậm để một nhịp mạng tốt không làm mục tiêu lên xuống (lựa chọn UX).
	RoomTargetFallHold     = 10 * time.Second
	RoomTargetFallSlackMs  = 30.0
	RoomTargetFallMsPerSec = 20.0
	roomFloorExpiry        = 5 * time.Second

	// PlayoutDelayURI theo libwebrtc rtp-hdrext/playout-delay; đơn vị 10 ms, tối đa 12 bit.
	PlayoutDelayURI      = "http://www.webrtc.org/experiments/rtp-hdrext/playout-delay"
	playoutDelayMaxUnits = 1000
)

func clamp(v, lo, hi float64) float64 { return math.Max(lo, math.Min(hi, v)) }

// LoopSample là số đo một track của một Viewer trong một nhịp điều khiển.
type LoopSample struct {
	E2EMs     float64 `json:"e2eMs"`
	ActualMs  float64 `json:"actualMs"`
	MinimumMs float64 `json:"minimumMs"`
}

// PlayoutLoop là bộ tích phân có giới hạn bước, đầu ra là độ trễ tối thiểu yêu cầu Chrome giữ.
type PlayoutLoop struct {
	requestedMs float64
	started     bool
}

func (l *PlayoutLoop) Step(targetE2EMs float64, s LoopSample) float64 {
	if !l.started {
		l.requestedMs = s.ActualMs
		l.started = true
	}
	if err := targetE2EMs - s.E2EMs; math.Abs(err) > PlayoutDeadZoneMs {
		l.requestedMs += clamp(PlayoutLoopGain*err, -PlayoutMaxStepMs, PlayoutMaxStepMs)
	}
	// Chỉ chặn chiều giảm: khi mạng chậm đột ngột, đệm cạn trong lúc E2E chưa đổi, chặn chiều tăng sẽ giữ Viewer ở mốc cũ.
	l.requestedMs = math.Max(l.requestedMs, s.ActualMs-PlayoutWindupMs)
	// Dưới mức tối thiểu tự nhiên của Chrome thì yêu cầu không còn tác dụng, hạ thêm chỉ làm chậm lần tăng sau.
	l.requestedMs = clamp(l.requestedMs, math.Max(0, s.MinimumMs-PlayoutMaxStepMs), JitterBufferTargetMaxMs)
	return l.requestedMs
}

type floorReport struct {
	ms float64
	at time.Time
}

// RoomTarget giữ độ trễ đầu-cuối mục tiêu chung của Room.
type RoomTarget struct {
	fixedMs, marginMs float64

	mu        sync.Mutex
	floors    map[string]floorReport
	currentMs float64
	fallSince time.Time
	updatedAt time.Time
}

func NewRoomTarget(fixedMs, marginMs float64) *RoomTarget {
	return &RoomTarget{fixedMs: fixedMs, marginMs: marginMs, floors: make(map[string]floorReport)}
}

func (r *RoomTarget) Report(viewer string, floorMs float64, now time.Time) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.floors[viewer] = floorReport{ms: floorMs, at: now}
}

func (r *RoomTarget) Target(now time.Time) float64 {
	if r.fixedMs > 0 {
		return r.fixedMs
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	want := 0.0
	for id, f := range r.floors {
		if now.Sub(f.at) > roomFloorExpiry {
			delete(r.floors, id)
			continue
		}
		if f.ms+r.marginMs <= RoomTargetMaxMs {
			want = math.Max(want, f.ms+r.marginMs)
		}
	}
	elapsed := now.Sub(r.updatedAt).Seconds()
	r.updatedAt = now
	switch {
	case want == 0:
	case want >= r.currentMs:
		r.currentMs = want
		r.fallSince = time.Time{}
	case want > r.currentMs-RoomTargetFallSlackMs:
		r.fallSince = time.Time{}
	case r.fallSince.IsZero():
		r.fallSince = now
	case now.Sub(r.fallSince) >= RoomTargetFallHold:
		r.currentMs = math.Max(want, r.currentMs-RoomTargetFallMsPerSec*elapsed)
	}
	return r.currentMs
}

// playoutDelayValue là mức MIN của extension playout-delay cho một Viewer; chưa đặt thì không gắn extension.
type playoutDelayValue struct {
	mu  sync.Mutex
	ms  float64
	set bool
}

func (v *playoutDelayValue) Set(ms float64) {
	v.mu.Lock()
	v.ms, v.set = ms, true
	v.mu.Unlock()
}

func (v *playoutDelayValue) extension() ([]byte, bool) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if !v.set {
		return nil, false
	}
	units := uint16(clamp(math.Round(v.ms/10), 0, playoutDelayMaxUnits))
	raw, err := rtp.PlayoutDelayExtension{MinDelay: units, MaxDelay: playoutDelayMaxUnits}.Marshal()
	return raw, err == nil
}

type playoutDelayFactory struct{ value *playoutDelayValue }

func newPlayoutDelayFactory(value *playoutDelayValue) interceptor.Factory {
	return &playoutDelayFactory{value: value}
}

func (f *playoutDelayFactory) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &playoutDelayInterceptor{value: f.value}, nil
}

type playoutDelayInterceptor struct {
	interceptor.NoOp
	value *playoutDelayValue
}

func (i *playoutDelayInterceptor) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	for _, ext := range info.RTPHeaderExtensions {
		if ext.URI != PlayoutDelayURI {
			continue
		}
		id := uint8(ext.ID)
		return interceptor.RTPWriterFunc(func(h *rtp.Header, p []byte, a interceptor.Attributes) (int, error) {
			if raw, ok := i.value.extension(); ok {
				_ = h.SetExtension(id, raw)
			}
			return writer.Write(h, p, a)
		})
	}
	return writer
}

// seqRewriterFactory giữ sequence number liên tục khi ReplaceTrack đổi Variant: mỗi track nguồn đánh số riêng, để
// nguyên thì Chrome coi khoảng nhảy là mất gói và gửi NACK.
type seqRewriterFactory struct{}

func (f *seqRewriterFactory) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &seqRewriter{}, nil
}

type seqRewriter struct{ interceptor.NoOp }

func (i *seqRewriter) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	if !strings.HasPrefix(strings.ToLower(info.MimeType), "video/") {
		return writer
	}
	var lastIn, offset uint16
	started := false
	return interceptor.RTPWriterFunc(func(h *rtp.Header, p []byte, a interceptor.Attributes) (int, error) {
		in := h.SequenceNumber
		if started && in != lastIn+1 {
			offset += lastIn + 1 - in
		}
		started, lastIn = true, in
		h.SequenceNumber = in + offset
		return writer.Write(h, p, a)
	})
}
