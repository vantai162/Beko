// Prototype #70: giả lập mạng UDP theo từng Viewer (trễ một chiều, jitter phân phối mũ, mất gói RTP/RTCP, giới hạn
// băng thông downlink) mà không cần quyền root hay `tc netem`.
package main

import (
	"container/heap"
	"math"
	"math/rand/v2"
	"net"
	"strconv"
	"sync"
	"sync/atomic"
	"time"
)

// NetProfile mô tả đường truyền giả lập cho một Viewer.
// Các mức lan/wan/wan-asym/slow4g khớp kịch bản của docs/research/scripts/netem-proxy.mjs (#4) để so sánh trực tiếp
// giữa Client Playback và Server Stream; thêm mất gói và bóp băng thông cho thực nghiệm WebRTC (#70, #28).
type NetProfile struct {
	Name              string  `json:"name"`
	DownDelayMs       float64 `json:"downDelayMs"`
	DownJitterMs      float64 `json:"downJitterMs"`
	UpDelayMs         float64 `json:"upDelayMs"`
	UpJitterMs        float64 `json:"upJitterMs"`
	DownLossPct       float64 `json:"downLossPct"`
	DownBandwidthKbps float64 `json:"downBandwidthKbps"`
}

// MaxNetemQueueDelay là trần hàng đợi tail-drop khi bóp băng thông downlink (lựa chọn kịch bản lab, cỡ bộ đệm router
// tầm trung để thấy cả bufferbloat lẫn rơi gói khi vượt trần băng thông).
const MaxNetemQueueDelay = 400 * time.Millisecond

var presetProfiles = map[string]NetProfile{
	"loopback": {Name: "loopback"},
	"lan":      {Name: "lan", DownDelayMs: 1, DownJitterMs: 1, UpDelayMs: 1, UpJitterMs: 1},
	"wan":      {Name: "wan", DownDelayMs: 20, DownJitterMs: 5, UpDelayMs: 20, UpJitterMs: 5},
	"wan-asym": {Name: "wan-asym", DownDelayMs: 10, DownJitterMs: 5, UpDelayMs: 40, UpJitterMs: 5},
	"slow4g":   {Name: "slow4g", DownDelayMs: 75, DownJitterMs: 30, UpDelayMs: 75, UpJitterMs: 30},
	"loss1":    {Name: "loss1", DownDelayMs: 20, DownJitterMs: 5, UpDelayMs: 20, UpJitterMs: 5, DownLossPct: 1},
	"loss2":    {Name: "loss2", DownDelayMs: 20, DownJitterMs: 5, UpDelayMs: 20, UpJitterMs: 5, DownLossPct: 2},
	"loss5":    {Name: "loss5", DownDelayMs: 20, DownJitterMs: 5, UpDelayMs: 20, UpJitterMs: 5, DownLossPct: 5},
	"throttled": {
		Name: "throttled", DownDelayMs: 40, DownJitterMs: 15, UpDelayMs: 40, UpJitterMs: 15,
		DownLossPct: 1, DownBandwidthKbps: 1500,
	},
	"throttled-tight": {
		Name: "throttled-tight", DownDelayMs: 50, DownJitterMs: 20, UpDelayMs: 50, UpJitterMs: 20,
		DownBandwidthKbps: 900,
	},
}

func resolveProfile(name string, query func(string) string) NetProfile {
	p, ok := presetProfiles[name]
	if !ok {
		p = presetProfiles["lan"]
		if name != "" {
			p.Name = name
		}
	}
	parseOpt := func(key string, dst *float64) {
		if raw := query(key); raw != "" {
			if v, err := strconv.ParseFloat(raw, 64); err == nil && v >= 0 {
				*dst = v
			}
		}
	}
	parseOpt("downDelayMs", &p.DownDelayMs)
	parseOpt("downJitterMs", &p.DownJitterMs)
	parseOpt("upDelayMs", &p.UpDelayMs)
	parseOpt("upJitterMs", &p.UpJitterMs)
	parseOpt("downLossPct", &p.DownLossPct)
	parseOpt("downBwKbps", &p.DownBandwidthKbps)
	return p
}

// isRTPOrRTCP theo RFC 7983 §7: byte đầu trong [128, 191] là RTP/RTCP, [0, 3] là STUN, [20, 63] là DTLS.
// Chỉ áp rơi gói và bóp băng thông cho RTP/RTCP để bắt tay ICE/DTLS ổn định trong lab.
func isRTPOrRTCP(b []byte) bool {
	return len(b) > 0 && b[0] >= 128 && b[0] <= 191
}

type NetemStats struct {
	DownPacketsSent   uint64 `json:"downPacketsSent"`
	DownBytesSent     uint64 `json:"downBytesSent"`
	DownDroppedRandom uint64 `json:"downDroppedRandom"`
	DownDroppedQueue  uint64 `json:"downDroppedQueue"`
	UpPacketsRecv     uint64 `json:"upPacketsRecv"`
}

type scheduledPacket struct {
	deliverAt time.Time
	seq       uint64
	payload   []byte
	addr      net.Addr
}

type packetHeap []*scheduledPacket

func (h packetHeap) Len() int { return len(h) }
func (h packetHeap) Less(i, j int) bool {
	if h[i].deliverAt.Equal(h[j].deliverAt) {
		return h[i].seq < h[j].seq
	}
	return h[i].deliverAt.Before(h[j].deliverAt)
}
func (h packetHeap) Swap(i, j int) { h[i], h[j] = h[j], h[i] }
func (h *packetHeap) Push(x any)   { *h = append(*h, x.(*scheduledPacket)) }
func (h *packetHeap) Pop() any {
	old := *h
	n := len(old)
	item := old[n-1]
	*h = old[:n-1]
	return item
}
func (h packetHeap) peek() time.Time { return h[0].deliverAt }

type delayQueue struct {
	mu      sync.Mutex
	pq      packetHeap
	seq     uint64
	wake    chan struct{}
	closed  chan struct{}
	deliver func(payload []byte, addr net.Addr)
}

func newDelayQueue(deliver func(payload []byte, addr net.Addr)) *delayQueue {
	q := &delayQueue{
		wake:    make(chan struct{}, 1),
		closed:  make(chan struct{}),
		deliver: deliver,
	}
	go q.run()
	return q
}

func (q *delayQueue) enqueue(at time.Time, payload []byte, addr net.Addr) {
	q.mu.Lock()
	q.seq++
	heap.Push(&q.pq, &scheduledPacket{deliverAt: at, seq: q.seq, payload: payload, addr: addr})
	q.mu.Unlock()
	select {
	case q.wake <- struct{}{}:
	default:
	}
}

func (q *delayQueue) close() {
	select {
	case <-q.closed:
	default:
		close(q.closed)
	}
}

func (q *delayQueue) run() {
	timer := time.NewTimer(time.Hour)
	timer.Stop()
	defer timer.Stop()

	for {
		q.mu.Lock()
		if len(q.pq) == 0 {
			q.mu.Unlock()
			select {
			case <-q.wake:
				continue
			case <-q.closed:
				return
			}
		}
		wait := time.Until(q.pq.peek())
		if wait <= 0 {
			pkt := heap.Pop(&q.pq).(*scheduledPacket)
			q.mu.Unlock()
			q.deliver(pkt.payload, pkt.addr)
			continue
		}
		q.mu.Unlock()

		timer.Reset(wait)
		select {
		case <-timer.C:
		case <-q.wake:
			if !timer.Stop() {
				select {
				case <-timer.C:
				default:
				}
			}
		case <-q.closed:
			return
		}
	}
}

type inboundPacket struct {
	payload []byte
	addr    net.Addr
	err     error
}

// netemPacketConn bọc net.PacketConn để áp NetProfile cho cả chiều xuống (WriteTo) và chiều lên (ReadFrom).
type netemPacketConn struct {
	net.PacketConn
	profile NetProfile
	now     func() time.Time

	rngMu             sync.Mutex
	rng               *rand.Rand
	nextWireTime      time.Time
	lastDownDeliverAt time.Time
	lastUpDeliverAt   time.Time

	downQ  *delayQueue
	upQ    *delayQueue
	upChan chan inboundPacket

	downSent          atomic.Uint64
	downBytes         atomic.Uint64
	downDroppedRandom atomic.Uint64
	downDroppedQueue  atomic.Uint64
	upRecv            atomic.Uint64

	closeOnce sync.Once
	closed    chan struct{}
}

func newNetemPacketConn(inner net.PacketConn, profile NetProfile, seed uint64, now func() time.Time) *netemPacketConn {
	if now == nil {
		now = time.Now
	}
	c := &netemPacketConn{
		PacketConn: inner,
		profile:    profile,
		now:        now,
		rng:        rand.New(rand.NewPCG(seed, seed^0x9e3779b97f4a7c15)),
		closed:     make(chan struct{}),
	}
	if profile.DownDelayMs > 0 || profile.DownJitterMs > 0 || profile.DownBandwidthKbps > 0 {
		c.downQ = newDelayQueue(func(payload []byte, addr net.Addr) {
			if _, err := c.PacketConn.WriteTo(payload, addr); err == nil {
				c.downSent.Add(1)
				c.downBytes.Add(uint64(len(payload)))
			}
		})
	}
	if profile.UpDelayMs > 0 || profile.UpJitterMs > 0 {
		c.upChan = make(chan inboundPacket, 1024)
		c.upQ = newDelayQueue(func(payload []byte, addr net.Addr) {
			select {
			case c.upChan <- inboundPacket{payload: payload, addr: addr}:
			case <-c.closed:
			}
		})
		go c.readLoop()
	}
	return c
}

// SetProfile đổi đường truyền giữa chừng; chỉ dùng giữa các profile có trễ vì hàng đợi được tạo lúc khởi tạo.
func (c *netemPacketConn) SetProfile(p NetProfile) {
	c.rngMu.Lock()
	c.profile = p
	c.rngMu.Unlock()
}

func (c *netemPacketConn) Profile() NetProfile {
	c.rngMu.Lock()
	defer c.rngMu.Unlock()
	return c.profile
}

func (c *netemPacketConn) expJitter(meanMs float64) time.Duration {
	if meanMs <= 0 {
		return 0
	}
	u := c.rng.Float64()
	if u >= 1 {
		u = 0.999999999
	}
	ms := -meanMs * math.Log(1-u)
	return time.Duration(ms * float64(time.Millisecond))
}

func (c *netemPacketConn) readLoop() {
	buf := make([]byte, 65536)
	for {
		n, addr, err := c.PacketConn.ReadFrom(buf)
		if err != nil {
			select {
			case c.upChan <- inboundPacket{err: err}:
			case <-c.closed:
			}
			return
		}
		c.upRecv.Add(1)
		cp := make([]byte, n)
		copy(cp, buf[:n])
		c.rngMu.Lock()
		jitter := c.expJitter(c.profile.UpJitterMs)
		deliverAt := c.now().Add(time.Duration(c.profile.UpDelayMs*float64(time.Millisecond)) + jitter)
		if deliverAt.Before(c.lastUpDeliverAt) {
			deliverAt = c.lastUpDeliverAt
		}
		c.lastUpDeliverAt = deliverAt
		c.rngMu.Unlock()
		c.upQ.enqueue(deliverAt, cp, addr)
	}
}

func (c *netemPacketConn) ReadFrom(p []byte) (int, net.Addr, error) {
	if c.upChan == nil {
		n, addr, err := c.PacketConn.ReadFrom(p)
		if err == nil {
			c.upRecv.Add(1)
		}
		return n, addr, err
	}
	select {
	case pkt := <-c.upChan:
		if pkt.err != nil {
			return 0, nil, pkt.err
		}
		n := copy(p, pkt.payload)
		return n, pkt.addr, nil
	case <-c.closed:
		return 0, nil, net.ErrClosed
	}
}

func (c *netemPacketConn) WriteTo(p []byte, addr net.Addr) (int, error) {
	now := c.now()
	rtpPkt := isRTPOrRTCP(p)

	c.rngMu.Lock()
	if rtpPkt && c.profile.DownLossPct > 0 && c.rng.Float64()*100 < c.profile.DownLossPct {
		c.rngMu.Unlock()
		c.downDroppedRandom.Add(1)
		return len(p), nil
	}

	wireAt := now
	if rtpPkt && c.profile.DownBandwidthKbps > 0 {
		// Cộng 28 byte IPv4+UDP header khi tính tốc độ truyền trên dây.
		bits := float64((len(p) + 28) * 8)
		serialDur := time.Duration((bits / (c.profile.DownBandwidthKbps * 1000)) * float64(time.Second))
		start := now
		if c.nextWireTime.After(start) {
			start = c.nextWireTime
		}
		finish := start.Add(serialDur)
		if finish.Sub(now) > MaxNetemQueueDelay {
			c.rngMu.Unlock()
			c.downDroppedQueue.Add(1)
			return len(p), nil
		}
		c.nextWireTime = finish
		wireAt = finish
	}
	jitter := c.expJitter(c.profile.DownJitterMs)
	deliverAt := wireAt.Add(time.Duration(c.profile.DownDelayMs*float64(time.Millisecond)) + jitter)
	// Giữ thứ tự FIFO theo luồng (giống hàng đợi router thật và netem-proxy.mjs) để jitter không tạo đảo gói giả
	// gây NACK ảo khi tỉ lệ mất gói bằng 0%.
	if deliverAt.Before(c.lastDownDeliverAt) {
		deliverAt = c.lastDownDeliverAt
	}
	c.lastDownDeliverAt = deliverAt
	c.rngMu.Unlock()

	if c.downQ == nil {
		n, err := c.PacketConn.WriteTo(p, addr)
		if err == nil {
			c.downSent.Add(1)
			c.downBytes.Add(uint64(n))
		}
		return n, err
	}

	cp := make([]byte, len(p))
	copy(cp, p)
	c.downQ.enqueue(deliverAt, cp, addr)
	return len(p), nil
}

func (c *netemPacketConn) Close() error {
	c.closeOnce.Do(func() {
		close(c.closed)
		if c.downQ != nil {
			c.downQ.close()
		}
		if c.upQ != nil {
			c.upQ.close()
		}
	})
	return c.PacketConn.Close()
}

func (c *netemPacketConn) Stats() NetemStats {
	return NetemStats{
		DownPacketsSent:   c.downSent.Load(),
		DownBytesSent:     c.downBytes.Load(),
		DownDroppedRandom: c.downDroppedRandom.Load(),
		DownDroppedQueue:  c.downDroppedQueue.Load(),
		UpPacketsRecv:     c.upRecv.Load(),
	}
}
