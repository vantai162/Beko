package api

import (
	"encoding/json"
	"net/http"
	"os"
	"strconv"

	"github.com/vantai162/Beko/media/internal/encode"
)

// PreEncoder là phần chạy tạo trước mà handler dùng; test thay bằng runner giả, không cần ffmpeg.
type PreEncoder interface {
	Start(job encode.Job) encode.Job
	Status(id string) (encode.Job, bool)
}

// EncodeBackendFromEnv chọn backend mã hoá: BEKO_ENCODE_BACKEND (libx264 mặc định, h264_nvenc khi có GPU
// NVIDIA, h264_qsv cho Intel). GPU là tuỳ chọn (transcode-variants.md §5.3).
func EncodeBackendFromEnv(getenv func(string) string) encode.Backend {
	switch getenv("BEKO_ENCODE_BACKEND") {
	case string(encode.BackendNvenc):
		return encode.BackendNvenc
	case string(encode.BackendQsv):
		return encode.BackendQsv
	default:
		return encode.BackendCpu
	}
}

// registerPreEncode gắn route tạo trước Variant (#57) vào mux.
func registerPreEncode(mux *http.ServeMux, preEncoder PreEncoder, backend encode.Backend, slots int) {
	if preEncoder == nil {
		return
	}

	mux.HandleFunc("POST /v1/pre-encode", func(w http.ResponseWriter, r *http.Request) {
		var request PreEncodeRequest
		if err := json.NewDecoder(r.Body).Decode(&request); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải là JSON PreEncodeRequest.")
			return
		}
		if request.JobID == "" || request.Path == "" {
			writeError(w, http.StatusBadRequest, "invalid_request", "Thiếu jobId hoặc path.")
			return
		}
		if _, err := os.Stat(request.Path); err != nil {
			writeError(w, http.StatusNotFound, "file_not_found", "Không thấy file ở đường dẫn đã cho.")
			return
		}

		estimate := encode.EstimatePreEncode(
			request.DurationMs, request.TargetHeight, request.OriginalHeight, backend, slots)
		target := request.TargetHeight
		if request.OriginalHeight > 0 && target > request.OriginalHeight {
			target = request.OriginalHeight
		}
		reason := ""
		if estimate.Capped {
			reason = "Mức xin cao hơn Original nên chỉ tạo trước tới Original (không upscale, quality.md mục 4)."
		}

		started := preEncoder.Start(encode.Job{
			ID:             request.JobID,
			Path:           request.Path,
			OutputPath:     request.Path + "." + strconv.Itoa(target) + "p." + string(backend) + ".mp4",
			TargetHeight:   target,
			OriginalHeight: request.OriginalHeight,
			DurationMs:     request.DurationMs,
			Backend:        backend,
			Estimate:       estimate,
		})

		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(PreEncodeResponse{
			JobID:                started.ID,
			State:                started.State,
			TargetHeight:         target,
			Capped:               estimate.Capped,
			EstimatedOutputBytes: estimate.OutputBytes,
			EstimatedEncodeMs:    estimate.EncodeMs,
			Backend:              string(backend),
			Reason:               reason,
		})
	})

	mux.HandleFunc("GET /v1/pre-encode/{jobId}", func(w http.ResponseWriter, r *http.Request) {
		job, ok := preEncoder.Status(r.PathValue("jobId"))
		if !ok {
			writeError(w, http.StatusNotFound, "job_not_found", "Không thấy việc tạo trước này.")
			return
		}
		w.Header().Set("Content-Type", "application/json")
		_ = json.NewEncoder(w).Encode(PreEncodeStatus{
			JobID:      job.ID,
			State:      job.State,
			OutputPath: job.OutputPath,
			Reason:     job.Reason,
		})
	})
}
