package api

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/vantai162/Beko/media/internal/analysis"
)

func TestHealthReturnsBootIDAndVersionAsCamelCaseJSON(t *testing.T) {
	want := Health{BootID: "boot-1", Version: "v-test"}
	rec := httptest.NewRecorder()

	NewHandler(want, nil).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/v1/health", nil))

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200", rec.Code)
	}
	var got map[string]string
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got["bootId"] != want.BootID || got["version"] != want.Version {
		t.Fatalf("body = %v, want bootId %q version %q", got, want.BootID, want.Version)
	}
}

// fakeAnalyzer đếm số lần thật sự chạy phân tích, để kiểm "không phân tích lại khi file không đổi".
type fakeAnalyzer struct {
	calls  int
	result AnalyzeResponse
	err    error
}

func (f *fakeAnalyzer) Analyze(_ context.Context, path string, _ bool, _ int64) (AnalyzeResponse, error) {
	f.calls++
	if f.err != nil {
		return AnalyzeResponse{}, f.err
	}
	result := f.result
	result.Path = path
	return result, nil
}

func postAnalysis(t *testing.T, handler http.Handler, body any) *httptest.ResponseRecorder {
	t.Helper()
	raw, err := json.Marshal(body)
	if err != nil {
		t.Fatal(err)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, httptest.NewRequest(http.MethodPost, "/v1/analysis", bytes.NewReader(raw)))
	return rec
}

func TestAnalysisReturnsResultAsJSON(t *testing.T) {
	fake := &fakeAnalyzer{result: AnalyzeResponse{Path: "x", FormatName: "matroska,webm", Fps: FpsVerdict{TrueFps: 23.976}}}
	rec := postAnalysis(t, NewHandler(Health{}, fake), AnalyzeRequest{Path: "/media/a.mkv"})

	if rec.Code != http.StatusOK {
		t.Fatalf("status = %d, want 200 (%s)", rec.Code, rec.Body)
	}
	var got AnalyzeResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &got); err != nil {
		t.Fatal(err)
	}
	if got.Path != "/media/a.mkv" || got.Fps.TrueFps != 23.976 {
		t.Fatalf("body = %+v", got)
	}
}

func TestAnalysisRejectsEmptyPath(t *testing.T) {
	rec := postAnalysis(t, NewHandler(Health{}, &fakeAnalyzer{}), AnalyzeRequest{})
	if rec.Code != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", rec.Code)
	}
}

func TestAnalysisMapsMissingFileTo404(t *testing.T) {
	fake := &fakeAnalyzer{err: os.ErrNotExist}
	rec := postAnalysis(t, NewHandler(Health{}, fake), AnalyzeRequest{Path: "/media/khong-co.mkv"})
	if rec.Code != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", rec.Code)
	}
}

func TestAnalysisMapsOtherErrorsTo422(t *testing.T) {
	fake := &fakeAnalyzer{err: errors.New("ffprobe hỏng")}
	rec := postAnalysis(t, NewHandler(Health{}, fake), AnalyzeRequest{Path: "/media/a.mkv"})
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("status = %d, want 422", rec.Code)
	}
}

func TestAnalysisUnavailableWithoutAnalyzer(t *testing.T) {
	rec := postAnalysis(t, NewHandler(Health{}, nil), AnalyzeRequest{Path: "/media/a.mkv"})
	if rec.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", rec.Code)
	}
}

// cachingTools tạo một file giả và trả Tools trỏ tới ffprobe giả ghi số lần chạy vào file runs cạnh nó.
// runCount đọc số lần đó.
func cachingTools(t *testing.T) (analysis.Tools, func() int) {
	t.Helper()
	dir := t.TempDir()
	script := filepath.Join(dir, "ffprobe")
	runsFile := filepath.Join(dir, "runs")
	// ffprobe giả: đếm lần chạy, in JSON tối thiểu cho cả metadata lẫn PTS.
	body := "#!/bin/sh\necho run >>" + runsFile + "\n" +
		"case \"$*\" in\n" +
		"*frame=pts_time*) printf '0.000000\\n0.041667\\n0.083333\\n' ;;\n" +
		"*) echo '{\"streams\":[{\"codec_type\":\"video\",\"codec_name\":\"h264\",\"width\":1920,\"height\":1080,\"r_frame_rate\":\"24000/1001\",\"avg_frame_rate\":\"24000/1001\",\"field_order\":\"progressive\"}],\"format\":{\"format_name\":\"matroska,webm\",\"duration\":\"10.0\"}}' ;;\n" +
		"esac\n"
	if err := os.WriteFile(script, []byte(body), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "a.mkv"), []byte("nội dung"), 0o644); err != nil {
		t.Fatal(err)
	}
	runCount := func() int {
		raw, err := os.ReadFile(runsFile)
		if os.IsNotExist(err) {
			return 0
		}
		if err != nil {
			t.Fatal(err)
		}
		return bytes.Count(raw, []byte("run\n"))
	}
	return analysis.Tools{FFprobe: script, FFmpeg: script}, runCount
}

func TestAnalysisCacheDoesNotReanalyzeUnchangedFile(t *testing.T) {
	tools, runCount := cachingTools(t)
	cache := NewAnalysisCache(tools, func() time.Time { return time.UnixMilli(1_000) })
	path := filepath.Join(filepath.Dir(tools.FFprobe), "a.mkv")

	first, err := cache.Analyze(context.Background(), path, false, 0)
	if err != nil {
		t.Fatalf("Analyze lần 1: %v", err)
	}
	afterFirst := runCount()
	if afterFirst == 0 {
		t.Fatal("chưa chạy ffprobe lần nào")
	}

	second, err := cache.Analyze(context.Background(), path, false, 0)
	if err != nil {
		t.Fatalf("Analyze lần 2: %v", err)
	}
	if runCount() != afterFirst {
		t.Fatalf("ffprobe chạy lại %d lần cho file không đổi", runCount()-afterFirst)
	}
	if first.Fps.TrueFps != second.Fps.TrueFps || first.AnalyzedAtMs != second.AnalyzedAtMs {
		t.Fatalf("kết quả lần 2 khác lần 1: %+v vs %+v", first, second)
	}
}

func TestAnalysisCacheReanalyzesWhenFileChanges(t *testing.T) {
	tools, runCount := cachingTools(t)
	cache := NewAnalysisCache(tools, time.Now)
	path := filepath.Join(filepath.Dir(tools.FFprobe), "a.mkv")

	if _, err := cache.Analyze(context.Background(), path, false, 0); err != nil {
		t.Fatal(err)
	}
	before := runCount()
	// Đổi nội dung (và mtime) của file: phải phân tích lại.
	later := time.Now().Add(2 * time.Second)
	if err := os.WriteFile(path, []byte("nội dung dài hơn hẳn"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(path, later, later); err != nil {
		t.Fatal(err)
	}
	if _, err := cache.Analyze(context.Background(), path, false, 0); err != nil {
		t.Fatal(err)
	}
	if runCount() == before {
		t.Fatal("file đổi nhưng không phân tích lại")
	}
}

func TestAnalysisCacheReanalyzesWhenOptionsChange(t *testing.T) {
	tools, runCount := cachingTools(t)
	cache := NewAnalysisCache(tools, time.Now)
	path := filepath.Join(filepath.Dir(tools.FFprobe), "a.mkv")

	if _, err := cache.Analyze(context.Background(), path, false, 0); err != nil {
		t.Fatal(err)
	}
	before := runCount()
	if _, err := cache.Analyze(context.Background(), path, true, 0); err != nil {
		t.Fatal(err)
	}
	if runCount() == before {
		t.Fatal("forceIdet đổi nhưng dùng lại kết quả cũ")
	}
}
