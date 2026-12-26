package api

import (
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/vantai162/Beko/media/internal/encode"
	"github.com/vantai162/Beko/media/internal/stream"
)

func playbackHandler(t *testing.T) http.Handler {
	t.Helper()
	rooms, err := stream.NewRooms(t.TempDir(), time.Now,
		func(context.Context, encode.Track, string, int64) (io.ReadCloser, error) {
			return nil, errors.New("file hỏng")
		}, nil)
	if err != nil {
		t.Fatal(err)
	}
	return NewHandlerWithPreEncode(Health{}, nil, nil, encode.BackendCpu, 1, rooms)
}

func call(handler http.Handler, method, path, body string) *httptest.ResponseRecorder {
	response := httptest.NewRecorder()
	handler.ServeHTTP(response, httptest.NewRequest(method, path, strings.NewReader(body)))
	return response
}

const playbackBody = `{"revision":1,"seq":1,"source":{"path":"/media/a.mkv","fileKey":"a","startTimeMs":0,"durationMs":60000},
"anchor":{"positionMs":0,"atServerMs":0,"playing":false},"tracks":[{"id":"video","kind":"video","codec":"copy","sourceCodec":"h264"}]}`

func TestPlaybackErrorsTellTheViewerWhatToDo(t *testing.T) {
	handler := playbackHandler(t)
	if got := call(handler, "PUT", "/v1/playback/r", playbackBody); got.Code != http.StatusNoContent {
		t.Fatalf("PUT: %d %s", got.Code, got.Body)
	}
	cases := []struct {
		path   string
		status int
		code   string
	}{
		{"/v1/playback/r/video/segment?atMs=0&seq=1", http.StatusBadGateway, "run_failed"},
		{"/v1/playback/r/video/run-cu/init", http.StatusConflict, "run_replaced"},
		{"/v1/playback/r/video/segment?atMs=x&seq=1", http.StatusBadRequest, "invalid_request"},
		{"/v1/playback/r/video/run-cu/-1", http.StatusBadRequest, "invalid_request"},
	}
	for _, c := range cases {
		got := call(handler, "GET", c.path, "")
		if got.Code != c.status || !strings.Contains(got.Body.String(), c.code) {
			t.Errorf("%s: %d %s", c.path, got.Code, got.Body)
		}
	}
	if got := call(handler, "DELETE", "/v1/playback/r", ""); got.Code != http.StatusNoContent {
		t.Errorf("DELETE: %d", got.Code)
	}
}

func TestPlaybackRejectsTracksItCannotMake(t *testing.T) {
	handler := playbackHandler(t)
	for _, body := range []string{
		"không phải JSON",
		`{"revision":1}`,
		strings.Replace(playbackBody, `"codec":"copy"`, `"codec":"h264"`, 1),
	} {
		if got := call(handler, "PUT", "/v1/playback/r", body); got.Code != http.StatusBadRequest {
			t.Errorf("%s: %d", body, got.Code)
		}
	}
}
