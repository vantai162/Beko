package rtc

import (
	"errors"
	"fmt"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/rtp"
	"github.com/pion/webrtc/v4"
)

// ErrRoomFull khi đã có MaxViewers phiên hoạt động; Beko phục vụ nhóm nhỏ, không mở rộng vô hạn.
var ErrRoomFull = errors.New("phòng đã đạt giới hạn 5 Viewer")

// RTPFrame là một frame đã mã hoá sẵn (H.264 hoặc Opus) cùng mốc PTS trên trục wall-clock UTC ms.
// Producer (ingest) đọc file/ffmpeg một lần rồi phát khung này; Broadcaster chỉ đóng gói và fan-out.
type RTPFrame struct {
	PTSMS      int64
	Payload    []byte
	Keyframe   bool
	LayerID    string
	AudioLevel int // chỉ dùng cho telemetry, không đổi payload
}

// ViewerLayer là yêu cầu layer riêng của một Viewer; Degrade then Skip đổi layer bằng SetLayer.
type ViewerLayer struct {
	Height int
	MaxFps int
	// OpusBitrateKbps chọn một trong playout.OpusStereoLevels (0 = mức High 256 kbit/s).
	OpusBitrateKbps int
}

// ViewerSession đại diện một PeerConnection đang xem.
type ViewerSession struct {
	ID       string
	PC       *webrtc.PeerConnection
	Layer    ViewerLayer
	JoinedAt time.Time
	// Sender của track video hiện hành: ReplaceTrack đổi layer mà không tạo lại PeerConnection.
	videoSender *webrtc.RTPSender
	mu          sync.Mutex
}

// LayerInfo mô tả một Variant đã mã hoá một lần, do ingest khai khi tạo Broadcaster.
type LayerInfo struct {
	ID           string
	Height       int
	MaxFps       int
	Bitrate      int
	KeyframeStep int // số frame giữa hai keyframe; mặc định KeyframeIntervalFrames
}

// Broadcaster giữ một bản mã hoá cho mỗi Variant và fan-out tới tối đa MaxViewers Viewer.
// Mọi Viewer nhận cùng RTP timestamp/mốc PTS; nhận layer riêng mà không mã hoá lại.
type Broadcaster struct {
	videoClock MediaClock
	audioClock MediaClock
	now        func() int64
	layerInfo  []LayerInfo

	mu      sync.Mutex
	layers  map[string]*webrtc.TrackLocalStaticRTP
	order   []string
	audio   *webrtc.TrackLocalStaticRTP
	viewers map[string]*ViewerSession
	closed  bool
	seq     atomic.Uint32
}

// NewBroadcaster tạo audio Opus stereo (#71) và một TrackLocalStaticRTP cho mỗi layer video đã mã hoá.
func NewBroadcaster(infos []LayerInfo, baseWallMS int64, now func() int64) (*Broadcaster, error) {
	if len(infos) == 0 {
		return nil, errors.New("cần ít nhất một layer video")
	}
	layerIDs := make([]string, 0, len(infos))
	for _, info := range infos {
		if info.ID == "" {
			return nil, errors.New("layer thiếu ID")
		}
		layerIDs = append(layerIDs, info.ID)
	}
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	videoCap := H264VideoTrack()
	audio, err := webrtc.NewTrackLocalStaticRTP(OpusStereoTrack(), "audio", "beko")
	if err != nil {
		return nil, err
	}
	b := &Broadcaster{
		videoClock: MediaClock{BaseWall: baseWallMS, BaseRTP: 100000, ClockRate: VideoClockRate},
		audioClock: MediaClock{BaseWall: baseWallMS, BaseRTP: 50000, ClockRate: AudioClockRate},
		now:        now,
		layerInfo:  append([]LayerInfo(nil), infos...),
		layers:     make(map[string]*webrtc.TrackLocalStaticRTP, len(layerIDs)),
		order:      append([]string(nil), layerIDs...),
		audio:      audio,
		viewers:    make(map[string]*ViewerSession),
	}
	for _, id := range layerIDs {
		track, terr := webrtc.NewTrackLocalStaticRTP(videoCap, "video", "beko-"+id)
		if terr != nil {
			return nil, terr
		}
		b.layers[id] = track
	}
	return b, nil
}

// AddViewer tạo Offer, gắn layer hiện hợp với Viewer + audio stereo, và trả SDP để coordinator chuyển tới trình duyệt.
func (b *Broadcaster) AddViewer(id string, layer ViewerLayer) (*webrtc.SessionDescription, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return nil, errors.New("broadcaster đã đóng")
	}
	if len(b.viewers) >= MaxViewers {
		return nil, fmt.Errorf("%w: có %d Viewer", ErrRoomFull, len(b.viewers))
	}
	if _, exists := b.viewers[id]; exists {
		return nil, fmt.Errorf("Viewer %s đã có phiên", id)
	}

	chosen, err := b.chooseLayerLocked(layer)
	if err != nil {
		return nil, err
	}
	pc, err := webrtc.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		return nil, err
	}
	videoTrack := b.layers[chosen.ID]
	sender, err := pc.AddTrack(videoTrack)
	if err != nil {
		_ = pc.Close()
		return nil, err
	}
	if _, err := pc.AddTrack(b.audio); err != nil {
		_ = pc.Close()
		return nil, err
	}
	// Đọc RTCP để interceptor (NACK, PLI, RR) nhận phản hồi từ trình duyệt.
	for _, s := range pc.GetSenders() {
		go func(snd *webrtc.RTPSender) {
			buf := make([]byte, 1500)
			for {
				if _, _, rerr := snd.Read(buf); rerr != nil {
					return
				}
			}
		}(s)
	}
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		_ = pc.Close()
		return nil, err
	}
	gatherDone := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		_ = pc.Close()
		return nil, err
	}
	<-gatherDone

	sess := &ViewerSession{
		ID: id, PC: pc, Layer: layer, JoinedAt: time.Now(), videoSender: sender,
	}
	b.viewers[id] = sess
	return pc.LocalDescription(), nil
}

// AcceptAnswer hoàn tất signaling sau khi Viewer trả SDP Answer qua coordinator.
func (b *Broadcaster) AcceptAnswer(id string, answer webrtc.SessionDescription) error {
	b.mu.Lock()
	sess, ok := b.viewers[id]
	b.mu.Unlock()
	if !ok {
		return fmt.Errorf("không thấy phiên Viewer %s", id)
	}
	return sess.PC.SetRemoteDescription(answer)
}

// SetLayer đổi layer của một Viewer mà không tạo lại PeerConnection (Degrade then Skip đổi bằng layer).
// TrackLocalStaticRTP được chia sẻ: bản mã hoá vẫn chỉ tạo một lần cho mỗi Variant.
func (b *Broadcaster) SetLayer(id string, next ViewerLayer) (string, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	sess, ok := b.viewers[id]
	if !ok {
		return "", fmt.Errorf("không thấy phiên Viewer %s", id)
	}
	chosen, err := b.chooseLayerLocked(next)
	if err != nil {
		return "", err
	}
	sess.mu.Lock()
	defer sess.mu.Unlock()
	sess.Layer = next
	if err := sess.videoSender.ReplaceTrack(b.layers[chosen.ID]); err != nil {
		return "", err
	}
	return chosen.ID, nil
}

func (b *Broadcaster) chooseLayerLocked(want ViewerLayer) (LayerInfo, error) {
	return VariantLayerInfos(b.layerInfo, want.Height, want.MaxFps)
}

// SendVideo fan-out một frame đã mã hoá tới đúng track của layer nó; trả số gói đã gửi.
func (b *Broadcaster) SendVideo(layerID string, frame RTPFrame) (int, error) {
	track, ok := b.layers[layerID]
	if !ok {
		return 0, fmt.Errorf("không có layer %s", layerID)
	}
	packets := H264Payloader(frame.Payload, b.videoClock.RTPAt(frame.PTSMS), uint16(b.seq.Load()+1))
	if len(packets) == 0 {
		return 0, nil
	}
	first := b.seq.Add(uint32(len(packets)))
	sent := 0
	for i, pkt := range packets {
		pkt.Header.SequenceNumber = uint16(first - uint32(len(packets)) + uint32(i) + 1)
		if err := track.WriteRTP(pkt); err == nil {
			sent++
		}
	}
	return sent, nil
}

// SendAudio fan-out một gói Opus stereo đã mã hoá theo mức #71 tới mọi Viewer (cùng một bản mã hoá).
func (b *Broadcaster) SendAudio(frame RTPFrame) error {
	pkt := &rtp.Packet{
		Header:  rtp.Header{Version: 2, PayloadType: 111, SequenceNumber: uint16(b.seq.Add(1)), Timestamp: b.audioClock.RTPAt(frame.PTSMS), Marker: true},
		Payload: frame.Payload,
	}
	return b.audio.WriteRTP(pkt)
}

// ViewerCount trả số phiên đang hoạt động.
func (b *Broadcaster) ViewerCount() int {
	b.mu.Lock()
	defer b.mu.Unlock()
	return len(b.viewers)
}

// RemoveViewer đóng một phiên khi Viewer rời Room hoặc hết hạn.
func (b *Broadcaster) RemoveViewer(id string) error {
	b.mu.Lock()
	sess, ok := b.viewers[id]
	delete(b.viewers, id)
	b.mu.Unlock()
	if !ok {
		return nil
	}
	return sess.PC.Close()
}

// Close đóng toàn bộ phiên; media server không giữ state nên dựng lại được từ PUT của coordinator.
func (b *Broadcaster) Close() error {
	b.mu.Lock()
	b.closed = true
	sessions := b.viewers
	b.viewers = make(map[string]*ViewerSession)
	b.mu.Unlock()
	var first error
	for _, sess := range sessions {
		if err := sess.PC.Close(); err != nil && first == nil {
			first = err
		}
	}
	return first
}
