package api

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/pion/webrtc/v4"

	"github.com/vantai162/Beko/media/internal/rtc"
)

// FanoutRoomState mô tả nguồn đã mã hoá sẵn và các Variant cho Server Stream (ADR 0001, #72).
type FanoutRoomState struct {
	SourcePath       string          `json:"sourcePath"`
	AudioIndex       int             `json:"audioIndex,omitempty"`
	AudioBitrateKbps int             `json:"audioBitrateKbps,omitempty"`
	Layers           []rtc.LayerInfo `json:"layers"`
}

type fanoutRoom struct {
	state       FanoutRoomState
	broadcaster *rtc.Broadcaster
	stopCh      chan struct{}
	once        sync.Once
}

// FanoutManager giữ broadcaster theo Room; dựng lại từ PUT của coordinator, không lưu gì lâu dài.
type FanoutManager struct {
	now   func() int64
	mu    sync.Mutex
	rooms map[string]*fanoutRoom
}

func NewFanoutManager(now func() int64) *FanoutManager {
	if now == nil {
		now = func() int64 { return time.Now().UnixMilli() }
	}
	return &FanoutManager{now: now, rooms: make(map[string]*fanoutRoom)}
}

func (m *FanoutManager) registerFanout(mux *http.ServeMux) {
	mux.HandleFunc("PUT /v1/fanout/{roomId}", func(w http.ResponseWriter, r *http.Request) {
		var body FanoutRoomState
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.SourcePath == "" || len(body.Layers) == 0 {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải có sourcePath và ít nhất một layer.")
			return
		}
		if _, err := os.Stat(body.SourcePath); err != nil {
			writeError(w, http.StatusNotFound, "file_not_found", "Không thấy Media File.")
			return
		}
		if err := m.Put(r.PathValue("roomId"), body); err != nil {
			writeError(w, http.StatusUnprocessableEntity, "fanout_failed", err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("DELETE /v1/fanout/{roomId}", func(w http.ResponseWriter, r *http.Request) {
		m.Delete(r.PathValue("roomId"))
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("DELETE /v1/fanout", func(w http.ResponseWriter, _ *http.Request) {
		m.Clear()
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("POST /v1/fanout/{roomId}/viewers/{viewerId}/offer", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Height          int `json:"height"`
			MaxFps          int `json:"maxFps"`
			OpusBitrateKbps int `json:"opusBitrateKbps"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải là JSON.")
			return
		}
		roomID, viewerID := r.PathValue("roomId"), r.PathValue("viewerId")
		offer, err := m.Offer(roomID, viewerID, rtc.ViewerLayer{
			Height: body.Height, MaxFps: body.MaxFps, OpusBitrateKbps: body.OpusBitrateKbps,
		})
		if errors.Is(err, rtc.ErrRoomFull) {
			writeError(w, http.StatusServiceUnavailable, "room_full", err.Error())
			return
		}
		if err != nil {
			writeError(w, http.StatusBadRequest, "offer_failed", err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(offer)
	})

	mux.HandleFunc("POST /v1/fanout/{roomId}/viewers/{viewerId}/answer", func(w http.ResponseWriter, r *http.Request) {
		var answer webrtc.SessionDescription
		if err := json.NewDecoder(r.Body).Decode(&answer); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "SDP answer không hợp lệ.")
			return
		}
		if err := m.Answer(r.PathValue("roomId"), r.PathValue("viewerId"), answer); err != nil {
			writeError(w, http.StatusBadRequest, "answer_failed", err.Error())
			return
		}
		w.WriteHeader(http.StatusNoContent)
	})

	// Degrade then Skip đổi layer của riêng một Viewer, không mã hoá lại và không đụng Viewer khác.
	mux.HandleFunc("PUT /v1/fanout/{roomId}/viewers/{viewerId}/layer", func(w http.ResponseWriter, r *http.Request) {
		var body struct {
			Height          int `json:"height"`
			MaxFps          int `json:"maxFps"`
			OpusBitrateKbps int `json:"opusBitrateKbps"`
		}
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải là JSON.")
			return
		}
		layerID, err := m.SetLayer(r.PathValue("roomId"), r.PathValue("viewerId"), rtc.ViewerLayer{
			Height: body.Height, MaxFps: body.MaxFps, OpusBitrateKbps: body.OpusBitrateKbps,
		})
		if err != nil {
			writeError(w, http.StatusBadRequest, "layer_failed", err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(map[string]string{"layerId": layerID})
	})

	mux.HandleFunc("DELETE /v1/fanout/{roomId}/viewers/{viewerId}", func(w http.ResponseWriter, r *http.Request) {
		_ = m.RemoveViewer(r.PathValue("roomId"), r.PathValue("viewerId"))
		w.WriteHeader(http.StatusNoContent)
	})
}

// Put dựng broadcaster cho một Room, mã hoá một lần cho mỗi Variant rồi phát RTP tới mọi Viewer.
// Trả lỗi nếu không chuẩn bị được nguồn; coordinator có thể gọi lại sau khi file sẵn sàng.
func (m *FanoutManager) Put(roomID string, state FanoutRoomState) error {
	b, err := rtc.NewBroadcaster(state.Layers, m.now(), m.now)
	if err != nil {
		return err
	}
	ctx, cancel := context.WithCancel(context.Background())
	if err := m.startStreams(ctx, b, state); err != nil {
		cancel()
		_ = b.Close()
		return err
	}
	m.mu.Lock()
	prev := m.rooms[roomID]
	room := &fanoutRoom{state: state, broadcaster: b, stopCh: make(chan struct{})}
	m.rooms[roomID] = room
	m.mu.Unlock()
	if prev != nil {
		prev.once.Do(func() { close(prev.stopCh) })
		_ = prev.broadcaster.Close()
	}
	go func() {
		<-room.stopCh
		cancel()
	}()
	return nil
}

// startStreams phát các bản đã mã hoá một lần cho mỗi layer và audio từ một mốc PTS chung.
func (m *FanoutManager) startStreams(ctx context.Context, b *rtc.Broadcaster, state FanoutRoomState) error {
	base := m.now()
	for _, layer := range state.Layers {
		path := filepath.Join(state.SourcePath, layer.ID+".h264")
		if _, err := os.Stat(path); err != nil {
			return fmt.Errorf("thiếu bản mã hoá %s: %w", path, err)
		}
		go func(id, p string) { _ = b.StreamVariant(ctx, id, p, base) }(layer.ID, path)
	}
	audioPath := filepath.Join(state.SourcePath, "audio.opus")
	if _, err := os.Stat(audioPath); err == nil {
		go func() { _ = b.StreamOpusStereo(ctx, audioPath, base) }()
	}
	return nil
}

func (m *FanoutManager) Offer(roomID, viewerID string, layer rtc.ViewerLayer) (*webrtc.SessionDescription, error) {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	m.mu.Unlock()
	if !ok {
		return nil, fmt.Errorf("phòng %s chưa có fanout", roomID)
	}
	return room.broadcaster.AddViewer(viewerID, layer)
}

func (m *FanoutManager) Answer(roomID, viewerID string, answer webrtc.SessionDescription) error {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	m.mu.Unlock()
	if !ok {
		return fmt.Errorf("phòng %s chưa có fanout", roomID)
	}
	return room.broadcaster.AcceptAnswer(viewerID, answer)
}

func (m *FanoutManager) SetLayer(roomID, viewerID string, layer rtc.ViewerLayer) (string, error) {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	m.mu.Unlock()
	if !ok {
		return "", fmt.Errorf("phòng %s chưa có fanout", roomID)
	}
	return room.broadcaster.SetLayer(viewerID, layer)
}

func (m *FanoutManager) RemoveViewer(roomID, viewerID string) error {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	m.mu.Unlock()
	if !ok {
		return nil
	}
	return room.broadcaster.RemoveViewer(viewerID)
}

func (m *FanoutManager) Delete(roomID string) {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	delete(m.rooms, roomID)
	m.mu.Unlock()
	if ok {
		room.once.Do(func() { close(room.stopCh) })
		_ = room.broadcaster.Close()
	}
}

func (m *FanoutManager) Clear() {
	m.mu.Lock()
	rooms := m.rooms
	m.rooms = make(map[string]*fanoutRoom)
	m.mu.Unlock()
	for _, room := range rooms {
		room.once.Do(func() { close(room.stopCh) })
		_ = room.broadcaster.Close()
	}
}

// ViewerCount trả số Viewer đang có trong một Room (dùng cho test và telemetry).
func (m *FanoutManager) ViewerCount(roomID string) int {
	m.mu.Lock()
	room, ok := m.rooms[roomID]
	m.mu.Unlock()
	if !ok {
		return 0
	}
	return room.broadcaster.ViewerCount()
}
