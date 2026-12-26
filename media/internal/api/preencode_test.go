package api

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	"github.com/vantai162/Beko/media/internal/encode"
)

// fakePreEncoder ghi lại việc được nhận, không chạy ffmpeg.
type fakePreEncoder struct {
	started []encode.Job
	jobs    map[string]encode.Job
}

func newFakePreEncoder() *fakePreEncoder {
	return &fakePreEncoder{jobs: map[string]encode.Job{}}
}

func (f *fakePreEncoder) Start(job encode.Job) encode.Job {
	job.State = encode.StateQueued
	f.started = append(f.started, job)
	f.jobs[job.ID] = job
	return job
}

func (f *fakePreEncoder) Status(id string) (encode.Job, bool) {
	job, ok := f.jobs[id]
	return job, ok
}

func postPreEncode(t *testing.T, handler http.Handler, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/pre-encode", bytes.NewReader(raw)))
	return rec
}

func existingFile(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "phim.mkv")
	if err := os.WriteFile(path, []byte("noi dung"), 0o644); err != nil {
		t.Fatal(err)
	}
	return path
}

// Xin tạo trước mức cao hơn Original phải bị hạ về Original và nói ra, không upscale (quality.md mục 4).
func TestPreEncodeNeverUpscalesAndExplainsTheCap(t *testing.T) {
	fake := newFakePreEncoder()
	handler := NewHandlerWithPreEncode(Health{}, nil, fake, encode.BackendCpu, 1, nil)

	rec := postPreEncode(t, handler, PreEncodeRequest{
		JobID: "job-1", Path: existingFile(t), TargetHeight: 2160, OriginalHeight: 1080, DurationMs: 60_000,
	})

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body)
	}
	var got PreEncodeResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.TargetHeight != 1080 || !got.Capped {
		t.Fatalf("body = %+v, muốn hạ về 1080p và Capped", got)
	}
	if got.Reason == "" {
		t.Error("bị hạ phải kèm lý do, không ẩn")
	}
	if len(fake.started) != 1 || fake.started[0].TargetHeight != 1080 {
		t.Fatalf("việc nhận = %+v", fake.started)
	}
}

// Việc đã nhận phải xem được trạng thái; việc lạ trả 404 thay vì im lặng.
func TestPreEncodeStatusIsReadable(t *testing.T) {
	fake := newFakePreEncoder()
	handler := NewHandlerWithPreEncode(Health{}, nil, fake, encode.BackendCpu, 1, nil)
	postPreEncode(t, handler, PreEncodeRequest{
		JobID: "job-2", Path: existingFile(t), TargetHeight: 720, OriginalHeight: 1080, DurationMs: 10_000,
	})

	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/pre-encode/job-2", nil))
	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var status PreEncodeStatus
	if err := json.Unmarshal(rec.Body.Bytes(), &status); err != nil {
		t.Fatal(err)
	}
	if status.JobID != "job-2" || status.State != encode.StateQueued {
		t.Fatalf("status = %+v", status)
	}

	missing := httptest.NewRecorder()
	handler.ServeHTTP(missing, httptest.NewRequest(http.MethodGet, "/v1/pre-encode/khong-co", nil))
	if missing.Code != http.StatusNotFound {
		t.Fatalf("việc lạ: status = %d, muốn 404", missing.Code)
	}
}

// Thiếu jobId/path hoặc file không tồn tại phải bị từ chối rõ ràng.
func TestPreEncodeValidatesRequest(t *testing.T) {
	handler := NewHandlerWithPreEncode(Health{}, nil, newFakePreEncoder(), encode.BackendCpu, 1, nil)

	if rec := postPreEncode(t, handler, PreEncodeRequest{Path: existingFile(t)}); rec.Code != http.StatusBadRequest {
		t.Errorf("thiếu jobId: status = %d, muốn 400", rec.Code)
	}
	missing := postPreEncode(t, handler, PreEncodeRequest{
		JobID: "j", Path: filepath.Join(t.TempDir(), "khong-co.mkv"), TargetHeight: 720, DurationMs: 1000,
	})
	if missing.Code != http.StatusNotFound {
		t.Errorf("file không tồn tại: status = %d, muốn 404", missing.Code)
	}
}

// Không cấu hình preEncoder thì route không tồn tại, phần còn lại vẫn chạy.
func TestPreEncodeRoutesAbsentWithoutEncoder(t *testing.T) {
	handler := NewHandler(Health{}, nil)
	rec := postPreEncode(t, handler, PreEncodeRequest{JobID: "j", Path: "x", TargetHeight: 720})
	if rec.Code != http.StatusNotFound && rec.Code != http.StatusMethodNotAllowed {
		t.Fatalf("status = %d, muốn không có route", rec.Code)
	}
}
