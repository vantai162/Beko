package api

import (
	"bytes"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/pion/webrtc/v4"

	"github.com/vantai162/Beko/media/internal/encode"
	"github.com/vantai162/Beko/media/internal/rtc"
)

func TestFanoutApiEncodesOnceAndServesFiveViewersWithOwnLayers(t *testing.T) {
	dir := t.TempDir()
	for _, name := range []string{"1080.h264", "720.h264", "360.h264", "audio.opus"} {
		if err := os.WriteFile(filepath.Join(dir, name), []byte{0, 0, 0, 1, 0x65, 0xaa}, 0o644); err != nil {
			t.Fatal(err)
		}
	}
	manager := NewFanoutManager(func() int64 { return 1_700_000_000_000 })
	handler := NewHandlerWithPreEncode(Health{BootID: "b"}, nil, nil, encode.BackendCpu, 1, nil, manager)

	state := FanoutRoomState{
		SourcePath: dir,
		Layers: []rtc.LayerInfo{
			{ID: "1080", Height: 1080, MaxFps: 60, Bitrate: 4000},
			{ID: "720", Height: 720, MaxFps: 60, Bitrate: 2500},
			{ID: "360", Height: 360, MaxFps: 30, Bitrate: 800},
		},
	}
	body, _ := json.Marshal(state)
	req := httptest.NewRequest(http.MethodPut, "/v1/fanout/room-1", bytes.NewReader(body))
	resp := httptest.NewRecorder()
	handler.ServeHTTP(resp, req)
	if resp.Code != http.StatusNoContent {
		t.Fatalf("PUT fanout: %d %s", resp.Code, resp.Body.String())
	}

	for i, height := range []int{1080, 720, 360, 720, 480} {
		id := fmt.Sprintf("v%d", i)
		offerBody, _ := json.Marshal(map[string]int{"height": height, "maxFps": 60})
		r := httptest.NewRequest(http.MethodPost, "/v1/fanout/room-1/viewers/"+id+"/offer", bytes.NewReader(offerBody))
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		if w.Code != http.StatusOK {
			t.Fatalf("offer %s: %d %s", id, w.Code, w.Body.String())
		}
		var sdp map[string]any
		if err := json.Unmarshal(w.Body.Bytes(), &sdp); err != nil || !strings.Contains(sdp["sdp"].(string), "m=video") {
			t.Fatalf("offer %s thiếu video SDP: %v", id, err)
		}
		answerPC, perr := webrtc.NewPeerConnection(webrtc.Configuration{})
		if perr != nil {
			t.Fatal(perr)
		}
		offerSDP := sdp["sdp"].(string)
		if _, err := answerPC.AddTransceiverFromKind(webrtc.RTPCodecTypeVideo); err != nil {
			t.Fatal(err)
		}
		if _, err := answerPC.AddTransceiverFromKind(webrtc.RTPCodecTypeAudio); err != nil {
			t.Fatal(err)
		}
		if err := answerPC.SetRemoteDescription(webrtc.SessionDescription{Type: webrtc.SDPTypeOffer, SDP: offerSDP}); err != nil {
			t.Fatal(err)
		}
		answer, err := answerPC.CreateAnswer(nil)
		if err != nil {
			t.Fatal(err)
		}
		answerBody, _ := json.Marshal(answer)
		ar := httptest.NewRequest(http.MethodPost, "/v1/fanout/room-1/viewers/"+id+"/answer", bytes.NewReader(answerBody))
		aw := httptest.NewRecorder()
		handler.ServeHTTP(aw, ar)
		if aw.Code != http.StatusNoContent {
			t.Fatalf("answer %s: %d %s", id, aw.Code, aw.Body.String())
		}
	}
	if manager.ViewerCount("room-1") != rtc.MaxViewers {
		t.Fatalf("phải có 5 Viewer, có %d", manager.ViewerCount("room-1"))
	}

	// Viewer v0 bị Degrade then Skip hạ từ 1080 xuống 360; không tạo lại phiên.
	layerBody, _ := json.Marshal(map[string]int{"height": 360, "maxFps": 30})
	r := httptest.NewRequest(http.MethodPut, "/v1/fanout/room-1/viewers/v0/layer", bytes.NewReader(layerBody))
	w := httptest.NewRecorder()
	handler.ServeHTTP(w, r)
	if w.Code != http.StatusOK {
		t.Fatalf("đổi layer: %d %s", w.Code, w.Body.String())
	}
	var result map[string]string
	_ = json.Unmarshal(w.Body.Bytes(), &result)
	if result["layerId"] != "360" {
		t.Fatalf("kỳ vọng hạ xuống 360, có %q", result["layerId"])
	}
}
