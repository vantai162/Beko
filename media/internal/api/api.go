package api

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"os"
)

// Analyzer là phần phân tích mà handler dùng; test thay bằng hàm giả, không cần ffprobe.
type Analyzer interface {
	Analyze(ctx context.Context, path string, forceIdet bool, bitrateHeavyBps int64) (AnalyzeResponse, error)
}

func NewHandler(health Health, analyzer Analyzer) http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /v1/health", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(health)
	})
	mux.HandleFunc("POST /v1/analysis", func(w http.ResponseWriter, r *http.Request) {
		if analyzer == nil {
			writeError(w, http.StatusServiceUnavailable, "analysis_unavailable", "Media Analysis chưa được cấu hình.")
			return
		}
		var request AnalyzeRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải là JSON AnalyzeRequest.")
			return
		}
		if request.Path == "" {
			writeError(w, http.StatusBadRequest, "invalid_request", "Thiếu path của Media File.")
			return
		}
		result, err := analyzer.Analyze(r.Context(), request.Path, request.ForceIdet, request.BitrateHeavyBps)
		if err != nil {
			if errors.Is(err, os.ErrNotExist) {
				writeError(w, http.StatusNotFound, "file_not_found", "Không thấy file ở đường dẫn đã cho.")
				return
			}
			writeError(w, http.StatusUnprocessableEntity, "analysis_failed", err.Error())
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(result)
	})
	return mux
}

func writeError(w http.ResponseWriter, status int, code, message string) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(map[string]string{"code": code, "message": message})
}
