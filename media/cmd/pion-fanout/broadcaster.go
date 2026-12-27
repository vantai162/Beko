// Prototype #70: một TrackLocalStaticRTP video + một TrackLocalStaticRTP audio chia sẻ cho tất cả Viewer (mã hoá một
// lần, fan-out tới 5 tab). Ghi lịch sử mốc PTS và thời điểm phát gói ở server để phân rã nguồn gây Skew.
package main

import (
	"math/rand/v2"
	"sync"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/rtp/codecs"
	"github.com/pion/webrtc/v4"
)

const (
	// VideoClockRate chuẩn RTP H.264 (RFC 6184).
	VideoClockRate = 90000
	// AudioClockRate chuẩn RTP Opus (RFC 7587).
	AudioClockRate = 48000
	// RTPMTU theo hằng số đóng gói của Pion (docs/research/sfu-anatomy.md).
	RTPMTU = 1200
)

type FrameSendRecord struct {
	RTP         uint32  `json:"rtp"`
	FrameIndex  int     `json:"frameIndex"`
	Keyframe    bool    `json:"keyframe"`
	Bytes       int     `json:"bytes"`
	Packets     int     `json:"packets"`
	PTSWallMs   float64 `json:"ptsWallMs"`
	SendStartMs float64 `json:"sendStartMs"`
	SendEndMs   float64 `json:"sendEndMs"`
}

type Broadcaster struct {
	assets         MediaAssets
	videoTrack     *webrtc.TrackLocalStaticRTP
	lowTrack       *webrtc.TrackLocalStaticRTP
	audioTrack     *webrtc.TrackLocalStaticRTP
	videoClock     MediaClock
	audioClock     MediaClock
	encodeJitterMs float64
	now            func() time.Time

	mu          sync.Mutex
	frames      []FrameSendRecord
	maxFrames   int
	videoSent   uint64
	audioSent   uint64
	keyframeMax int
	switches    []func()
	stopCh      chan struct{}
	stopOnce    sync.Once
}

func newBroadcaster(assets MediaAssets, encodeJitterMs float64, now func() time.Time) (*Broadcaster, error) {
	if now == nil {
		now = time.Now
	}
	videoCodec := webrtc.RTPCodecCapability{
		MimeType:    webrtc.MimeTypeH264,
		ClockRate:   VideoClockRate,
		SDPFmtpLine: "level-asymmetry-allowed=1;packetization-mode=1;profile-level-id=42e01f",
	}
	videoTrack, err := webrtc.NewTrackLocalStaticRTP(videoCodec, "video", "beko-proto")
	if err != nil {
		return nil, err
	}
	var lowTrack *webrtc.TrackLocalStaticRTP
	if len(assets.LowVideoFrames) > 0 {
		if lowTrack, err = webrtc.NewTrackLocalStaticRTP(videoCodec, "video", "beko-proto"); err != nil {
			return nil, err
		}
	}
	audioTrack, err := webrtc.NewTrackLocalStaticRTP(
		webrtc.RTPCodecCapability{
			MimeType:    webrtc.MimeTypeOpus,
			ClockRate:   AudioClockRate,
			Channels:    2,
			SDPFmtpLine: "minptime=10;useinbandfec=1;stereo=1",
		},
		"audio", "beko-proto",
	)
	if err != nil {
		return nil, err
	}

	baseWall := now()
	b := &Broadcaster{
		assets:         assets,
		videoTrack:     videoTrack,
		lowTrack:       lowTrack,
		audioTrack:     audioTrack,
		videoClock:     MediaClock{BaseWall: baseWall, BaseRTP: 100000, ClockRate: VideoClockRate},
		audioClock:     MediaClock{BaseWall: baseWall, BaseRTP: 50000, ClockRate: AudioClockRate},
		encodeJitterMs: encodeJitterMs,
		now:            now,
		maxFrames:      4000,
		stopCh:         make(chan struct{}),
	}
	return b, nil
}

func (b *Broadcaster) Start() {
	go b.runVideo()
	go b.runAudio()
}

func (b *Broadcaster) Stop() {
	b.stopOnce.Do(func() { close(b.stopCh) })
}

// SwitchAtKeyframe chạy fn ngay trước keyframe kế tiếp, lúc không có gói nào của frame cũ đang gửi dở.
func (b *Broadcaster) SwitchAtKeyframe(fn func()) {
	b.mu.Lock()
	b.switches = append(b.switches, fn)
	b.mu.Unlock()
}

func writeFrame(track *webrtc.TrackLocalStaticRTP, seq rtp.Sequencer, payloads [][]byte, rtpTS uint32) {
	for i, pl := range payloads {
		_ = track.WriteRTP(&rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    96,
				SequenceNumber: seq.NextSequenceNumber(),
				Timestamp:      rtpTS,
				Marker:         i == len(payloads)-1,
			},
			Payload: pl,
		})
	}
}

func (b *Broadcaster) FramesSince(sinceMs float64) []FrameSendRecord {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]FrameSendRecord, 0, len(b.frames))
	for _, r := range b.frames {
		if r.SendStartMs >= sinceMs {
			out = append(out, r)
		}
	}
	return out
}

func (b *Broadcaster) runVideo() {
	payloader := &codecs.H264Payloader{}
	lowPayloader := &codecs.H264Payloader{}
	seq, lowSeq := rtp.NewFixedSequencer(1), rtp.NewFixedSequencer(30000)
	ticksPerFrame := uint32(VideoClockRate / b.assets.FPS)
	frameDur := time.Second / time.Duration(b.assets.FPS)
	total := len(b.assets.VideoFrames)
	rng := rand.New(rand.NewPCG(70, 2026))

	for n := uint64(0); ; n++ {
		targetWall := b.videoClock.BaseWall.Add(time.Duration(n) * frameDur)
		releaseWall := targetWall
		if b.encodeJitterMs > 0 {
			// Mô phỏng dao động thời điểm encoder nhả frame trong khi RTP timestamp vẫn giữ đúng nhịp PTS.
			releaseWall = targetWall.Add(time.Duration(rng.Float64() * b.encodeJitterMs * float64(time.Millisecond)))
		}
		if wait := time.Until(releaseWall); wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-timer.C:
			case <-b.stopCh:
				timer.Stop()
				return
			}
		} else {
			select {
			case <-b.stopCh:
				return
			default:
			}
		}

		frame := b.assets.VideoFrames[int(n%uint64(total))]
		if frame.Keyframe {
			b.mu.Lock()
			pending := b.switches
			b.switches = nil
			b.mu.Unlock()
			for _, fn := range pending {
				fn()
			}
		}
		rtpTS := b.videoClock.BaseRTP + uint32(n)*ticksPerFrame
		payloads := payloader.Payload(RTPMTU-12, frame.AnnexB)
		sendStart := b.now()
		writeFrame(b.videoTrack, seq, payloads, rtpTS)
		sendEnd := b.now()
		if b.lowTrack != nil {
			writeFrame(b.lowTrack, lowSeq, lowPayloader.Payload(RTPMTU-12, b.assets.LowVideoFrames[int(n%uint64(total))].AnnexB), rtpTS)
		}

		rec := FrameSendRecord{
			RTP:         rtpTS,
			FrameIndex:  frame.Index,
			Keyframe:    frame.Keyframe,
			Bytes:       len(frame.AnnexB),
			Packets:     len(payloads),
			PTSWallMs:   float64(targetWall.UnixNano()) / 1e6,
			SendStartMs: float64(sendStart.UnixNano()) / 1e6,
			SendEndMs:   float64(sendEnd.UnixNano()) / 1e6,
		}
		b.mu.Lock()
		b.videoSent++
		if frame.Keyframe && len(payloads) > b.keyframeMax {
			b.keyframeMax = len(payloads)
		}
		b.frames = append(b.frames, rec)
		if len(b.frames) > b.maxFrames {
			b.frames = b.frames[len(b.frames)-b.maxFrames:]
		}
		b.mu.Unlock()
	}
}

func (b *Broadcaster) runAudio() {
	seq := rtp.NewFixedSequencer(1)
	total := len(b.assets.AudioFrames)
	var samplesSent uint64

	for n := uint64(0); ; n++ {
		frame := b.assets.AudioFrames[int(n%uint64(total))]
		targetWall := b.audioClock.BaseWall.Add(time.Duration(samplesSent) * time.Second / AudioClockRate)
		if wait := time.Until(targetWall); wait > 0 {
			timer := time.NewTimer(wait)
			select {
			case <-timer.C:
			case <-b.stopCh:
				timer.Stop()
				return
			}
		} else {
			select {
			case <-b.stopCh:
				return
			default:
			}
		}

		rtpTS := b.audioClock.BaseRTP + uint32(samplesSent)
		pkt := &rtp.Packet{
			Header: rtp.Header{
				Version:        2,
				PayloadType:    111,
				SequenceNumber: seq.NextSequenceNumber(),
				Timestamp:      rtpTS,
				Marker:         n == 0,
			},
			Payload: frame.Payload,
		}
		_ = b.audioTrack.WriteRTP(pkt)
		samplesSent += uint64(frame.Samples)
		b.mu.Lock()
		b.audioSent++
		b.mu.Unlock()
	}
}
