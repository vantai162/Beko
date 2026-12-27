// Prototype #70: media server Go + Pion tối giản phát một luồng H.264 + Opus tới 5 tab Chrome/Edge bằng
// TrackLocalStaticRTP, có giả lập mạng UDP theo từng Viewer để đo Skew tự nhiên và phân rã nguồn gây lệch.
//
// Chạy nhanh bằng một lệnh (tự tạo video/audio thử bằng ffmpeg nếu chưa có):
//
//	cd media && go run ./cmd/pion-fanout
//
// Rồi mở 5 tab Chrome tới http://127.0.0.1:8090/?viewer=v0&profile=lan ... v4.
// Prototype là công cụ nghiên cứu của #70, sẽ được viết lại khi triển khai #72.
package main

import (
	_ "embed"
	"encoding/json"
	"flag"
	"fmt"
	"hash/fnv"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"sync"
	"time"

	"github.com/pion/interceptor"
	"github.com/pion/interceptor/pkg/nack"
	"github.com/pion/interceptor/pkg/report"
	"github.com/pion/webrtc/v4"
)

//go:embed index.html
var indexHTML []byte

// NackResponderSizeDefault theo docs/research/sfu-anatomy.md: 4096 gói đủ phủ ~2 s ở 20 Mbit/s (mặc định Pion 1024).
const NackResponderSizeDefault = 4096

type viewerSession struct {
	ID        string
	Profile   NetProfile
	PC        *webrtc.PeerConnection
	Netem     *netemPacketConn
	Telemetry *telemetryCollector
	Control   *viewerControl
	JoinedAt  time.Time
}

type serverState struct {
	broadcaster    *Broadcaster
	srMode         string
	absCaptureTime bool
	flexFec        bool
	nackSize       uint16
	controlMode    string
	commonMs       float64
	room           *RoomTarget

	mu      sync.Mutex
	viewers map[string]*viewerSession
}

func main() {
	addr := flag.String("addr", "127.0.0.1:8090", "địa chỉ HTTP lắng nghe")
	mediaDir := flag.String("media-dir", filepath.Join(os.TempDir(), "beko-pion-fanout"), "thư mục lưu media thử")
	fps := flag.Int("fps", 30, "fps của video thử")
	durationS := flag.Int("duration", 40, "thời lượng vòng lặp video thử (giây)")
	bitrateKbps := flag.Int("bitrate-kbps", 1500, "bitrate video H.264 (kbit/s)")
	srMode := flag.String("sr", "pts", "chế độ RTCP Sender Report: pts (Phương án C #28) hoặc default (Pion mặc định)")
	absCaptureTime := flag.Bool("abs-capture-time", true, "bật RTP header extension abs-capture-time")
	flexFec := flag.Bool("flexfec", false, "đăng ký FlexFEC-03 trong SDP để kiểm chứng Chrome negotiate (#28 Q5)")
	nackSize := flag.Uint("nack-size", NackResponderSizeDefault, "cỡ bộ đệm NACK responder (luỹ thừa của 2)")
	encodeJitterMs := flag.Float64("encode-jitter-ms", 0, "dao động giả lập lúc encoder nhả frame (ms) để đối chiếu SR")
	controlMode := flag.String("control", controlNone, "cơ chế Synchronized Playout: none | common | jbt | pd (#5)")
	commonMs := flag.Float64("common-ms", 300, "jitterBufferTarget chung khi -control=common (ms)")
	roomTargetMs := flag.Float64("room-target-ms", 0, "độ trễ đầu-cuối cố định của Room (ms); 0 là tự chọn theo Viewer chậm nhất")
	marginMs := flag.Float64("margin-ms", RoomTargetMarginMs, "khoảng dư trên mức sàn của Viewer chậm nhất (ms)")
	lowKbps := flag.Int("low-kbps", 0, "bitrate của Variant thấp để thử đổi Variant giữa chừng (kbit/s); 0 là tắt")
	flag.Parse()

	videoPath, audioPath, err := ensureTestMedia(*mediaDir, *fps, *durationS, *bitrateKbps)
	if err != nil {
		log.Fatalf("chuẩn bị media thử thất bại: %v", err)
	}
	vFrames, err := loadH264Frames(videoPath)
	if err != nil {
		log.Fatalf("đọc H.264 thất bại: %v", err)
	}
	aFrames, err := loadOpusFrames(audioPath)
	if err != nil {
		log.Fatalf("đọc Opus thất bại: %v", err)
	}

	assets := MediaAssets{
		FPS:          *fps,
		BitrateKbps:  *bitrateKbps,
		VideoFrames:  vFrames,
		AudioFrames:  aFrames,
		VideoPath:    videoPath,
		AudioPath:    audioPath,
		KeyframeStep: *fps,
	}
	if *lowKbps > 0 {
		lowPath, _, err := ensureTestMedia(*mediaDir, *fps, *durationS, *lowKbps)
		if err != nil {
			log.Fatalf("chuẩn bị Variant thấp thất bại: %v", err)
		}
		if assets.LowVideoFrames, err = loadH264Frames(lowPath); err != nil {
			log.Fatalf("đọc Variant thấp thất bại: %v", err)
		}
	}
	broadcaster, err := newBroadcaster(assets, *encodeJitterMs, time.Now)
	if err != nil {
		log.Fatalf("khởi tạo broadcaster thất bại: %v", err)
	}
	broadcaster.Start()
	defer broadcaster.Stop()

	state := &serverState{
		broadcaster:    broadcaster,
		srMode:         *srMode,
		absCaptureTime: *absCaptureTime,
		flexFec:        *flexFec,
		nackSize:       uint16(*nackSize),
		controlMode:    *controlMode,
		commonMs:       *commonMs,
		room:           NewRoomTarget(*roomTargetMs, *marginMs),
		viewers:        make(map[string]*viewerSession),
	}

	mux := http.NewServeMux()
	mux.HandleFunc("/", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		_, _ = w.Write(indexHTML)
	})
	mux.HandleFunc("/join", state.handleJoin)
	mux.HandleFunc("/answer", state.handleAnswer)
	mux.HandleFunc("/status", state.handleStatus)
	mux.HandleFunc("/server-frames", state.handleServerFrames)
	mux.HandleFunc("POST /control", state.handleControl)
	mux.HandleFunc("/control-log", state.handleControlLog)
	mux.HandleFunc("POST /profile", state.handleSetProfile)
	mux.HandleFunc("POST /layer", state.handleSetLayer)

	log.Printf("pion-fanout nghe tại http://%s (fps=%d, bitrate=%dk, sr=%s, absCapture=%v, flexfec=%v, nack=%d, frames=%d)",
		*addr, *fps, *bitrateKbps, *srMode, *absCaptureTime, *flexFec, *nackSize, len(vFrames))
	if err := http.ListenAndServe(*addr, mux); err != nil {
		log.Fatal(err)
	}
}

func seedForViewer(id string) uint64 {
	h := fnv.New64a()
	_, _ = h.Write([]byte("beko-pion-fanout:" + id))
	return h.Sum64()
}

func (s *serverState) handleJoin(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "chỉ nhận POST", http.StatusMethodNotAllowed)
		return
	}

	q := r.URL.Query()
	viewerID := q.Get("viewer")
	if viewerID == "" {
		viewerID = fmt.Sprintf("v-%d", time.Now().UnixNano()%10000)
	}
	profile := resolveProfile(q.Get("profile"), q.Get)
	srMode := s.srMode
	if override := q.Get("sr"); override == "default" || override == "pts" {
		srMode = override
	}
	flexFec := s.flexFec
	if override := q.Get("flexfec"); override == "1" || override == "true" {
		flexFec = true
	} else if override == "0" || override == "false" {
		flexFec = false
	}

	control := &viewerControl{mode: s.controlMode, commonMs: s.commonMs, playoutDelay: &playoutDelayValue{}}
	pc, netemConn, collector, err := s.newPeerConnection(viewerID, profile, srMode, flexFec, control)
	if err != nil {
		http.Error(w, "tạo PeerConnection thất bại: "+err.Error(), http.StatusInternalServerError)
		return
	}

	if _, err := pc.AddTrack(s.broadcaster.videoTrack); err != nil {
		_ = pc.Close()
		_ = netemConn.Close()
		http.Error(w, "gắn video track thất bại: "+err.Error(), http.StatusInternalServerError)
		return
	}
	if _, err := pc.AddTrack(s.broadcaster.audioTrack); err != nil {
		_ = pc.Close()
		_ = netemConn.Close()
		http.Error(w, "gắn audio track thất bại: "+err.Error(), http.StatusInternalServerError)
		return
	}

	// Đọc RTCP từ các sender để interceptor (NACK, PLI, RR) nhận gói phản hồi từ trình duyệt.
	for _, sender := range pc.GetSenders() {
		go func(snd *webrtc.RTPSender) {
			buf := make([]byte, 1500)
			for {
				if _, _, rerr := snd.Read(buf); rerr != nil {
					return
				}
			}
		}(sender)
	}

	// Media server là bên tạo SDP Offer (đúng kiến trúc service-boundary.md) để chủ động đề xuất header extension
	// abs-capture-time và FlexFEC-03 cho trình duyệt.
	offer, err := pc.CreateOffer(nil)
	if err != nil {
		_ = pc.Close()
		_ = netemConn.Close()
		http.Error(w, "CreateOffer thất bại: "+err.Error(), http.StatusInternalServerError)
		return
	}
	gatherDone := webrtc.GatheringCompletePromise(pc)
	if err := pc.SetLocalDescription(offer); err != nil {
		_ = pc.Close()
		_ = netemConn.Close()
		http.Error(w, "SetLocalDescription thất bại: "+err.Error(), http.StatusInternalServerError)
		return
	}
	<-gatherDone

	s.mu.Lock()
	if prev, ok := s.viewers[viewerID]; ok {
		_ = prev.PC.Close()
		_ = prev.Netem.Close()
	}
	s.viewers[viewerID] = &viewerSession{
		ID:        viewerID,
		Profile:   profile,
		PC:        pc,
		Netem:     netemConn,
		Telemetry: collector,
		Control:   control,
		JoinedAt:  time.Now(),
	}
	s.mu.Unlock()

	pc.OnConnectionStateChange(func(st webrtc.PeerConnectionState) {
		if st == webrtc.PeerConnectionStateClosed || st == webrtc.PeerConnectionStateFailed {
			_ = netemConn.Close()
		}
	})

	resp := map[string]any{
		"type":              pc.LocalDescription().Type.String(),
		"sdp":               pc.LocalDescription().SDP,
		"viewer":            viewerID,
		"profile":           profile,
		"srMode":            srMode,
		"absCaptureEnabled": s.absCaptureTime,
		"flexFecEnabled":    flexFec,
		"baseWallMs":        float64(s.broadcaster.videoClock.BaseWall.UnixNano()) / 1e6,
		"baseVideoRTP":      s.broadcaster.videoClock.BaseRTP,
		"baseAudioRTP":      s.broadcaster.audioClock.BaseRTP,
		"fps":               s.broadcaster.assets.FPS,
		"control":           s.controlMode,
		"controlIntervalMs": PlayoutControlInterval.Milliseconds(),
	}
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(resp)
}

func (s *serverState) handleAnswer(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, "chỉ nhận POST", http.StatusMethodNotAllowed)
		return
	}
	viewerID := r.URL.Query().Get("viewer")
	var answer webrtc.SessionDescription
	if err := json.NewDecoder(r.Body).Decode(&answer); err != nil {
		http.Error(w, "SDP answer không hợp lệ: "+err.Error(), http.StatusBadRequest)
		return
	}
	s.mu.Lock()
	sess, ok := s.viewers[viewerID]
	s.mu.Unlock()
	if !ok {
		http.Error(w, "không thấy phiên viewer "+viewerID, http.StatusNotFound)
		return
	}
	if err := sess.PC.SetRemoteDescription(answer); err != nil {
		http.Error(w, "SetRemoteDescription thất bại: "+err.Error(), http.StatusBadRequest)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *serverState) newPeerConnection(viewerID string, profile NetProfile, srMode string, flexFec bool, control *viewerControl) (*webrtc.PeerConnection, *netemPacketConn, *telemetryCollector, error) {
	udpConn, err := net.ListenUDP("udp4", &net.UDPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 0})
	if err != nil {
		return nil, nil, nil, err
	}
	netemConn := newNetemPacketConn(udpConn, profile, seedForViewer(viewerID), time.Now)
	udpMux := webrtc.NewICEUDPMux(nil, netemConn)

	me := &webrtc.MediaEngine{}
	if err := me.RegisterDefaultCodecs(); err != nil {
		_ = netemConn.Close()
		return nil, nil, nil, err
	}
	if s.absCaptureTime {
		ext := webrtc.RTPHeaderExtensionCapability{URI: AbsCaptureTimeURI}
		_ = me.RegisterHeaderExtension(ext, webrtc.RTPCodecTypeVideo)
		_ = me.RegisterHeaderExtension(ext, webrtc.RTPCodecTypeAudio)
	}

	if control.mode == controlPD {
		_ = me.RegisterHeaderExtension(webrtc.RTPHeaderExtensionCapability{URI: PlayoutDelayURI}, webrtc.RTPCodecTypeVideo)
	}

	ir := &interceptor.Registry{}

	if flexFec {
		// Đăng ký trước các interceptor sửa gói RTP theo đúng yêu cầu của Pion ConfigureFlexFEC03.
		if err := webrtc.ConfigureFlexFEC03(49, me, ir); err != nil {
			_ = netemConn.Close()
			return nil, nil, nil, err
		}
	}

	// NACK responder cỡ cấu hình (mặc định 4096 gói theo sfu-anatomy.md).
	me.RegisterFeedback(webrtc.RTCPFeedback{Type: "nack"}, webrtc.RTPCodecTypeVideo)
	me.RegisterFeedback(webrtc.RTCPFeedback{Type: "nack", Parameter: "pli"}, webrtc.RTPCodecTypeVideo)
	nackResponder, err := nack.NewResponderInterceptor(nack.ResponderSize(s.nackSize))
	if err != nil {
		_ = netemConn.Close()
		return nil, nil, nil, err
	}
	ir.Add(nackResponder)

	if s.absCaptureTime {
		ir.Add(newAbsCaptureFactory(s.broadcaster.videoClock, s.broadcaster.audioClock))
	}

	if srMode == "default" {
		senderFactory, err := report.NewSenderInterceptor(report.SenderInterval(SenderReportInterval))
		if err != nil {
			_ = netemConn.Close()
			return nil, nil, nil, err
		}
		ir.Add(senderFactory)
	} else {
		ir.Add(newPTSSRFactory(SenderReportInterval, time.Now, s.broadcaster.videoClock, s.broadcaster.audioClock))
	}

	collector := newTelemetryCollector(time.Now)
	ir.Add(collector)
	if control.mode == controlPD {
		ir.Add(newPlayoutDelayFactory(control.playoutDelay))
	}
	// Thêm sau cùng để chạy trước mọi interceptor khác: NACK responder phải thấy sequence number đã viết lại.
	ir.Add(&seqRewriterFactory{})

	se := webrtc.SettingEngine{}
	se.SetICEUDPMux(udpMux)
	se.SetNetworkTypes([]webrtc.NetworkType{webrtc.NetworkTypeUDP4})
	se.SetIncludeLoopbackCandidate(true)

	api := webrtc.NewAPI(
		webrtc.WithMediaEngine(me),
		webrtc.WithInterceptorRegistry(ir),
		webrtc.WithSettingEngine(se),
	)
	pc, err := api.NewPeerConnection(webrtc.Configuration{})
	if err != nil {
		_ = netemConn.Close()
		return nil, nil, nil, err
	}
	return pc, netemConn, collector, nil
}

func (s *serverState) handleStatus(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	viewers := make(map[string]any, len(s.viewers))
	for id, v := range s.viewers {
		viewers[id] = map[string]any{
			"profile":   v.Profile,
			"state":     v.PC.ConnectionState().String(),
			"netem":     v.Netem.Stats(),
			"rtcp":      v.Telemetry.Snapshot(),
			"joinedAt":  v.JoinedAt.UnixMilli(),
			"writesCnt": len(v.Telemetry.WritesSnapshot()),
		}
	}
	s.mu.Unlock()

	s.broadcaster.mu.Lock()
	videoSent := s.broadcaster.videoSent
	audioSent := s.broadcaster.audioSent
	keyframeMax := s.broadcaster.keyframeMax
	s.broadcaster.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"nowMs":           float64(time.Now().UnixNano()) / 1e6,
		"srMode":          s.srMode,
		"absCaptureTime":  s.absCaptureTime,
		"flexFec":         s.flexFec,
		"nackSize":        s.nackSize,
		"fps":             s.broadcaster.assets.FPS,
		"bitrateKbps":     s.broadcaster.assets.BitrateKbps,
		"baseWallMs":      float64(s.broadcaster.videoClock.BaseWall.UnixNano()) / 1e6,
		"baseVideoRTP":    s.broadcaster.videoClock.BaseRTP,
		"videoFramesSent": videoSent,
		"audioFramesSent": audioSent,
		"keyframeMaxPkts": keyframeMax,
		"viewers":         viewers,
	})
}

func (s *serverState) handleServerFrames(w http.ResponseWriter, r *http.Request) {
	sinceMs := 0.0
	if raw := r.URL.Query().Get("sinceMs"); raw != "" {
		if v, err := strconv.ParseFloat(raw, 64); err == nil {
			sinceMs = v
		}
	}
	s.mu.Lock()
	peerWrites := make(map[string][]FramePeerWrite, len(s.viewers))
	peerStats := make(map[string]any, len(s.viewers))
	for id, v := range s.viewers {
		peerWrites[id] = v.Telemetry.WritesSnapshot()
		peerStats[id] = map[string]any{
			"profile": v.Profile,
			"netem":   v.Netem.Stats(),
			"rtcp":    v.Telemetry.Snapshot(),
		}
	}
	s.mu.Unlock()

	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(map[string]any{
		"frames":     s.broadcaster.FramesSince(sinceMs),
		"peerWrites": peerWrites,
		"peerStats":  peerStats,
	})
}
