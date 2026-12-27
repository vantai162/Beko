// Prototype #5: đầu vào HTTP của vòng điều khiển kín và các tác động giữa chừng (đổi mạng, đổi Variant) cho lab.
package main

import (
	"encoding/json"
	"net/http"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"
)

const (
	controlNone   = "none"   // không điều khiển (nền #70)
	controlCommon = "common" // một jitterBufferTarget cố định, giống nhau cho mọi Viewer
	controlJBT    = "jbt"    // vòng kín, trình duyệt đặt jitterBufferTarget cho video và audio
	controlPD     = "pd"     // vòng kín, server ghi playout-delay vào gói video; audio theo A/V sync của Chrome
)

type controlReport struct {
	NowMs   float64     `json:"nowMs"`
	FloorMs float64     `json:"floorMs"`
	Video   *LoopSample `json:"video"`
	Audio   *LoopSample `json:"audio"`
}

type controlReply struct {
	RoomTargetMs float64  `json:"roomTargetMs"`
	VideoMs      *float64 `json:"videoMs"`
	AudioMs      *float64 `json:"audioMs"`
}

type controlLogEntry struct {
	AtMs float64 `json:"atMs"`
	controlReport
	controlReply
}

type viewerControl struct {
	mode         string
	commonMs     float64
	playoutDelay *playoutDelayValue

	mu    sync.Mutex
	video PlayoutLoop
	audio PlayoutLoop
	log   []controlLogEntry
}

func (c *viewerControl) step(room *RoomTarget, viewer string, rep controlReport, now time.Time) controlReply {
	c.mu.Lock()
	defer c.mu.Unlock()
	var reply controlReply
	switch c.mode {
	case controlCommon:
		common := c.commonMs
		reply = controlReply{VideoMs: &common, AudioMs: &common}
	case controlJBT, controlPD:
		// Viewer không hiện frame nào trong nhịp vừa rồi thì không có số đo: giữ nguyên, không để nó kéo Room.
		if rep.Video != nil {
			room.Report(viewer, rep.FloorMs, now)
		}
		reply.RoomTargetMs = room.Target(now)
		if rep.Video != nil && reply.RoomTargetMs > 0 {
			v := c.video.Step(reply.RoomTargetMs, *rep.Video)
			if c.mode == controlPD {
				c.playoutDelay.Set(v)
			}
			reply.VideoMs = &v
		}
		if c.mode == controlJBT && rep.Audio != nil && reply.RoomTargetMs > 0 {
			a := c.audio.Step(reply.RoomTargetMs, *rep.Audio)
			reply.AudioMs = &a
		}
	}
	c.log = append(c.log, controlLogEntry{AtMs: float64(now.UnixNano()) / 1e6, controlReport: rep, controlReply: reply})
	return reply
}

func (s *serverState) session(r *http.Request) (*viewerSession, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	sess, ok := s.viewers[r.URL.Query().Get("viewer")]
	return sess, ok
}

func (s *serverState) handleControl(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.session(r)
	if !ok {
		http.Error(w, "không thấy viewer", http.StatusNotFound)
		return
	}
	var rep controlReport
	if err := json.NewDecoder(r.Body).Decode(&rep); err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}
	// HTTP không đi qua netem nên cộng tay độ trễ hai chiều của profile, để vòng điều khiển chịu đúng RTT của Viewer.
	p := sess.Netem.Profile()
	time.Sleep(time.Duration((p.UpDelayMs + p.UpJitterMs) * float64(time.Millisecond)))
	reply := sess.Control.step(s.room, sess.ID, rep, time.Now())
	time.Sleep(time.Duration((p.DownDelayMs + p.DownJitterMs) * float64(time.Millisecond)))
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(reply)
}

func (s *serverState) handleControlLog(w http.ResponseWriter, _ *http.Request) {
	s.mu.Lock()
	out := make(map[string][]controlLogEntry, len(s.viewers))
	for id, v := range s.viewers {
		v.Control.mu.Lock()
		out[id] = append([]controlLogEntry(nil), v.Control.log...)
		v.Control.mu.Unlock()
	}
	s.mu.Unlock()
	w.Header().Set("Content-Type", "application/json")
	_ = json.NewEncoder(w).Encode(out)
}

func (s *serverState) handleSetProfile(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.session(r)
	p, known := presetProfiles[r.URL.Query().Get("profile")]
	if !ok || !known {
		http.Error(w, "không thấy viewer hoặc profile", http.StatusNotFound)
		return
	}
	sess.Netem.SetProfile(p)
	w.WriteHeader(http.StatusNoContent)
}

func (s *serverState) handleSetLayer(w http.ResponseWriter, r *http.Request) {
	sess, ok := s.session(r)
	if !ok {
		http.Error(w, "không thấy viewer", http.StatusNotFound)
		return
	}
	track := s.broadcaster.videoTrack
	if r.URL.Query().Get("layer") == "low" {
		if track = s.broadcaster.lowTrack; track == nil {
			http.Error(w, "server chạy không có -low-kbps", http.StatusConflict)
			return
		}
	}
	for _, snd := range sess.PC.GetSenders() {
		if snd.Track() != nil && snd.Track().Kind() == webrtc.RTPCodecTypeVideo {
			s.broadcaster.SwitchAtKeyframe(func() { _ = snd.ReplaceTrack(track) })
		}
	}
	w.WriteHeader(http.StatusNoContent)
}
