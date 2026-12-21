// Prototype #70: interceptor cho Phương án C của docs/research/sfu-anatomy.md:
//   - PTSSenderReportInterceptor: gửi RTCP Sender Report ánh xạ RTP↔NTP trực tiếp từ đồng hồ media PTS, không phụ thuộc
//     lúc gói ra khỏi socket.
//   - AbsCaptureTimeInterceptor: gắn RTP header extension abs-capture-time từ đồng hồ PTS để kiểm chứng Chrome có đưa ra
//     JS qua RTCRtpSynchronizationSource.captureTimestamp hay không (#28 câu hỏi 1).
//   - TelemetryInterceptor: đếm NACK/PLI/FIR/RR nhận được và ghi lại thời điểm gửi gói cho từng Viewer để tách phần
//     lệch do vòng lặp fan-out phía server.
package main

import (
	"math"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/rtcp"
	"github.com/pion/rtp"
)

const (
	// SenderReportInterval theo docs/research/sfu-anatomy.md (mặc định Pion, dày hơn LiveKit 3 s vì SR là đầu vào sync).
	SenderReportInterval = time.Second
	// AbsCaptureTimeURI theo libwebrtc rtp-hdrext/abs-capture-time.
	AbsCaptureTimeURI = "http://www.webrtc.org/experiments/rtp-hdrext/abs-capture-time"
	// ntpEpochOffsetSeconds là số giây giữa 1900-01-01 và 1970-01-01 (RFC 5905 §6).
	ntpEpochOffsetSeconds = 2208988800
)

// MediaClock định nghĩa ánh xạ tuyến tính giữa mốc wall-clock của server và timestamp RTP của một track.
type MediaClock struct {
	BaseWall  time.Time
	BaseRTP   uint32
	ClockRate uint32
}

// TimeToNTP đổi time.Time sang định dạng NTP 64-bit (32 bit giây + 32 bit phần lẻ, RFC 5905 §6).
func TimeToNTP(t time.Time) uint64 {
	sec := uint64(t.Unix() + ntpEpochOffsetSeconds)
	frac := uint64(math.Round(float64(t.Nanosecond()) * (float64(uint64(1)<<32) / 1e9)))
	if frac >= (1 << 32) {
		sec++
		frac = 0
	}
	return (sec << 32) | (frac & 0xffffffff)
}

// RTPAt tính RTP timestamp tương ứng với thời điểm t trên trục media PTS.
func (c MediaClock) RTPAt(t time.Time) uint32 {
	deltaSec := t.Sub(c.BaseWall).Seconds()
	ticks := int64(math.Round(deltaSec * float64(c.ClockRate)))
	return uint32(int64(c.BaseRTP) + ticks)
}

// WallAt đổi một RTP timestamp (hỗ trợ wrap-around 32-bit theo nửa vòng gần nhất) về mốc wall-clock PTS.
func (c MediaClock) WallAt(rtpTS uint32) time.Time {
	diff := int32(rtpTS - c.BaseRTP)
	ns := (int64(diff) * int64(time.Second)) / int64(c.ClockRate)
	return c.BaseWall.Add(time.Duration(ns))
}

type ptsSRFactory struct {
	interval   time.Duration
	now        func() time.Time
	videoClock MediaClock
	audioClock MediaClock
}

func newPTSSRFactory(interval time.Duration, now func() time.Time, videoClock, audioClock MediaClock) interceptor.Factory {
	if now == nil {
		now = time.Now
	}
	if interval <= 0 {
		interval = SenderReportInterval
	}
	return &ptsSRFactory{
		interval:   interval,
		now:        now,
		videoClock: videoClock,
		audioClock: audioClock,
	}
}

func (f *ptsSRFactory) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &ptsSRInterceptor{
		interval:   f.interval,
		now:        f.now,
		videoClock: f.videoClock,
		audioClock: f.audioClock,
		streams:    make(map[uint32]*ptsSRStream),
		closed:     make(chan struct{}),
	}, nil
}

type ptsSRStream struct {
	ssrc        uint32
	clock       MediaClock
	packetCount atomic.Uint32
	octetCount  atomic.Uint32
}

type ptsSRInterceptor struct {
	interceptor.NoOp
	interval   time.Duration
	now        func() time.Time
	videoClock MediaClock
	audioClock MediaClock

	mu      sync.Mutex
	streams map[uint32]*ptsSRStream
	started bool
	closed  chan struct{}
	once    sync.Once
}

func (i *ptsSRInterceptor) BindRTCPWriter(writer interceptor.RTCPWriter) interceptor.RTCPWriter {
	i.mu.Lock()
	if !i.started {
		i.started = true
		go i.loop(writer)
	}
	i.mu.Unlock()
	return writer
}

func (i *ptsSRInterceptor) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	clk := i.videoClock
	if strings.HasPrefix(strings.ToLower(info.MimeType), "audio/") {
		clk = i.audioClock
	}
	st := &ptsSRStream{ssrc: info.SSRC, clock: clk}
	i.mu.Lock()
	i.streams[info.SSRC] = st
	i.mu.Unlock()

	return interceptor.RTPWriterFunc(func(header *rtp.Header, payload []byte, attributes interceptor.Attributes) (int, error) {
		st.packetCount.Add(1)
		st.octetCount.Add(uint32(len(payload)))
		return writer.Write(header, payload, attributes)
	})
}

func (i *ptsSRInterceptor) UnbindLocalStream(info *interceptor.StreamInfo) {
	i.mu.Lock()
	delete(i.streams, info.SSRC)
	i.mu.Unlock()
}

func (i *ptsSRInterceptor) Close() error {
	i.once.Do(func() { close(i.closed) })
	return nil
}

func (i *ptsSRInterceptor) loop(writer interceptor.RTCPWriter) {
	// Gửi SR đầu tiên sớm (200 ms) để trình duyệt sớm có ánh xạ RTP↔NTP.
	initial := time.NewTimer(200 * time.Millisecond)
	defer initial.Stop()
	select {
	case <-initial.C:
		i.sendAll(writer)
	case <-i.closed:
		return
	}

	ticker := time.NewTicker(i.interval)
	defer ticker.Stop()
	for {
		select {
		case <-ticker.C:
			i.sendAll(writer)
		case <-i.closed:
			return
		}
	}
}

func (i *ptsSRInterceptor) sendAll(writer interceptor.RTCPWriter) {
	i.mu.Lock()
	list := make([]*ptsSRStream, 0, len(i.streams))
	for _, s := range i.streams {
		list = append(list, s)
	}
	i.mu.Unlock()

	now := i.now()
	ntp := TimeToNTP(now)
	for _, s := range list {
		if s.packetCount.Load() == 0 {
			continue
		}
		sr := &rtcp.SenderReport{
			SSRC:        s.ssrc,
			NTPTime:     ntp,
			RTPTime:     s.clock.RTPAt(now),
			PacketCount: s.packetCount.Load(),
			OctetCount:  s.octetCount.Load(),
		}
		_, _ = writer.Write([]rtcp.Packet{sr}, nil)
	}
}

type absCaptureFactory struct {
	videoClock MediaClock
	audioClock MediaClock
}

func newAbsCaptureFactory(videoClock, audioClock MediaClock) interceptor.Factory {
	return &absCaptureFactory{videoClock: videoClock, audioClock: audioClock}
}

func (f *absCaptureFactory) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &absCaptureInterceptor{videoClock: f.videoClock, audioClock: f.audioClock}, nil
}

type absCaptureInterceptor struct {
	interceptor.NoOp
	videoClock MediaClock
	audioClock MediaClock
}

func (i *absCaptureInterceptor) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	var extID uint8
	for _, ext := range info.RTPHeaderExtensions {
		if ext.URI == AbsCaptureTimeURI {
			extID = uint8(ext.ID)
			break
		}
	}
	if extID == 0 {
		return writer
	}
	clk := i.videoClock
	if strings.HasPrefix(strings.ToLower(info.MimeType), "audio/") {
		clk = i.audioClock
	}
	return interceptor.RTPWriterFunc(func(header *rtp.Header, payload []byte, attributes interceptor.Attributes) (int, error) {
		captureTime := clk.WallAt(header.Timestamp)
		ext := rtp.NewAbsCaptureTimeExtension(captureTime)
		raw, err := ext.Marshal()
		if err == nil {
			_ = header.SetExtension(extID, raw)
		}
		return writer.Write(header, payload, attributes)
	})
}

// ViewerRTCPStats gom số liệu RTCP và thời điểm ghi gói từ phía server cho một Viewer.
type ViewerRTCPStats struct {
	NACKMessages         uint64  `json:"nackMessages"`
	NACKPacketsRequested uint64  `json:"nackPacketsRequested"`
	PLICount             uint64  `json:"pliCount"`
	FIRCount             uint64  `json:"firCount"`
	RRCount              uint64  `json:"rrCount"`
	LastRRLossFraction   uint8   `json:"lastRrLossFraction"`
	LastRRCumulativeLost uint32  `json:"lastRrCumulativeLost"`
	LastRRJitter         uint32  `json:"lastRrJitter"`
	VideoPacketsWritten  uint64  `json:"videoPacketsWritten"`
	AudioPacketsWritten  uint64  `json:"audioPacketsWritten"`
	AbsCaptureExtID      int     `json:"absCaptureExtId"`
	FanoutSpreadSampleMs float64 `json:"-"`
}

type FramePeerWrite struct {
	RTP         uint32  `json:"rtp"`
	LastWriteMs float64 `json:"lastWriteMs"`
}

type telemetryCollector struct {
	mu             sync.Mutex
	stats          ViewerRTCPStats
	lastVideoWrite []FramePeerWrite
	maxWrites      int
	now            func() time.Time
}

func newTelemetryCollector(now func() time.Time) *telemetryCollector {
	if now == nil {
		now = time.Now
	}
	return &telemetryCollector{
		maxWrites: 3000,
		now:       now,
	}
}

func (c *telemetryCollector) Snapshot() ViewerRTCPStats {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.stats
}

func (c *telemetryCollector) WritesSnapshot() []FramePeerWrite {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := make([]FramePeerWrite, len(c.lastVideoWrite))
	copy(out, c.lastVideoWrite)
	return out
}

func (c *telemetryCollector) NewInterceptor(_ string) (interceptor.Interceptor, error) {
	return &telemetryInterceptor{collector: c}, nil
}

type telemetryInterceptor struct {
	interceptor.NoOp
	collector *telemetryCollector
}

func (i *telemetryInterceptor) BindLocalStream(info *interceptor.StreamInfo, writer interceptor.RTPWriter) interceptor.RTPWriter {
	isVideo := strings.HasPrefix(strings.ToLower(info.MimeType), "video/")
	if isVideo {
		for _, ext := range info.RTPHeaderExtensions {
			if ext.URI == AbsCaptureTimeURI {
				i.collector.mu.Lock()
				i.collector.stats.AbsCaptureExtID = ext.ID
				i.collector.mu.Unlock()
			}
		}
	}
	return interceptor.RTPWriterFunc(func(header *rtp.Header, payload []byte, attributes interceptor.Attributes) (int, error) {
		n, err := writer.Write(header, payload, attributes)
		if err == nil {
			i.collector.mu.Lock()
			if isVideo {
				i.collector.stats.VideoPacketsWritten++
				if header.Marker {
					nowMs := float64(i.collector.now().UnixNano()) / 1e6
					i.collector.lastVideoWrite = append(i.collector.lastVideoWrite, FramePeerWrite{
						RTP:         header.Timestamp,
						LastWriteMs: nowMs,
					})
					if len(i.collector.lastVideoWrite) > i.collector.maxWrites {
						i.collector.lastVideoWrite = i.collector.lastVideoWrite[len(i.collector.lastVideoWrite)-i.collector.maxWrites:]
					}
				}
			} else {
				i.collector.stats.AudioPacketsWritten++
			}
			i.collector.mu.Unlock()
		}
		return n, err
	})
}

func (i *telemetryInterceptor) BindRTCPReader(reader interceptor.RTCPReader) interceptor.RTCPReader {
	return interceptor.RTCPReaderFunc(func(b []byte, a interceptor.Attributes) (int, interceptor.Attributes, error) {
		n, attrs, err := reader.Read(b, a)
		if err != nil {
			return n, attrs, err
		}
		pkts, uerr := rtcp.Unmarshal(b[:n])
		if uerr != nil {
			return n, attrs, nil
		}
		i.collector.mu.Lock()
		for _, p := range pkts {
			switch v := p.(type) {
			case *rtcp.TransportLayerNack:
				i.collector.stats.NACKMessages++
				for _, pair := range v.Nacks {
					i.collector.stats.NACKPacketsRequested += uint64(len(pair.PacketList()))
				}
			case *rtcp.PictureLossIndication:
				i.collector.stats.PLICount++
			case *rtcp.FullIntraRequest:
				i.collector.stats.FIRCount++
			case *rtcp.ReceiverReport:
				i.collector.stats.RRCount++
				if len(v.Reports) > 0 {
					r := v.Reports[0]
					i.collector.stats.LastRRLossFraction = r.FractionLost
					i.collector.stats.LastRRCumulativeLost = r.TotalLost
					i.collector.stats.LastRRJitter = r.Jitter
				}
			}
		}
		i.collector.mu.Unlock()
		return n, attrs, nil
	})
}
