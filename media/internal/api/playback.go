package api

import (
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"strconv"

	"github.com/vantai162/Beko/media/internal/encode"
	"github.com/vantai162/Beko/media/internal/stream"
)

func registerPlayback(mux *http.ServeMux, rooms *stream.Rooms) {
	if rooms == nil {
		return
	}

	mux.HandleFunc("PUT /v1/playback/{roomId}", func(w http.ResponseWriter, r *http.Request) {
		var body PlaybackState
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.Source.Path == "" {
			writeError(w, http.StatusBadRequest, "invalid_request", "Body phải là JSON PlaybackState có source.path.")
			return
		}
		state := stream.RoomState{
			Revision: body.Revision,
			Seq:      body.Seq,
			Source:   stream.Source(body.Source),
			Anchor:   stream.Anchor(body.Anchor),
		}
		for _, item := range body.Tracks {
			track := encode.Track{
				ID: item.ID, Kind: encode.TrackKind(item.Kind), Codec: item.Codec, SourceCodec: item.SourceCodec,
				AudioIndex: item.AudioTrackIndex, BitrateKbps: item.BitrateKbps,
				Height: item.Height, MaxFps: item.MaxFps,
			}
			if err := track.Validate(); err != nil {
				writeError(w, http.StatusBadRequest, "invalid_request", err.Error())
				return
			}
			state.Tracks = append(state.Tracks, track)
		}
		rooms.Put(r.PathValue("roomId"), state)
		w.WriteHeader(http.StatusNoContent)
	})

	// Coordinator vừa khởi động: quên mọi Room của lần chạy trước.
	mux.HandleFunc("DELETE /v1/playback", func(w http.ResponseWriter, _ *http.Request) {
		rooms.Clear()
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("DELETE /v1/playback/{roomId}", func(w http.ResponseWriter, r *http.Request) {
		rooms.Delete(r.PathValue("roomId"))
		w.WriteHeader(http.StatusNoContent)
	})

	mux.HandleFunc("GET /v1/playback/{roomId}/{track}/segment", func(w http.ResponseWriter, r *http.Request) {
		atMs, atErr := strconv.ParseInt(r.URL.Query().Get("atMs"), 10, 64)
		seq, seqErr := strconv.ParseInt(r.URL.Query().Get("seq"), 10, 64)
		if atErr != nil || seqErr != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "atMs và seq phải là số nguyên.")
			return
		}
		segment, err := rooms.SegmentAt(r.Context(), r.PathValue("roomId"), r.PathValue("track"), atMs, seq)
		writeSegment(w, segment, err)
	})

	mux.HandleFunc("GET /v1/playback/{roomId}/{track}/{runId}/init", func(w http.ResponseWriter, r *http.Request) {
		init, err := rooms.Init(r.PathValue("roomId"), r.PathValue("track"), r.PathValue("runId"))
		if err != nil {
			writeSegment(w, nil, err)
			return
		}
		w.Header().Set("Content-Type", "video/mp4")
		_, _ = w.Write(init)
	})

	mux.HandleFunc("GET /v1/playback/{roomId}/{track}/{runId}/{segment}", func(w http.ResponseWriter, r *http.Request) {
		index, err := strconv.Atoi(r.PathValue("segment"))
		if err != nil || index < 0 {
			writeError(w, http.StatusBadRequest, "invalid_request", "Số thứ tự đoạn phải là số nguyên không âm.")
			return
		}
		segment, err := rooms.SegmentByIndex(
			r.Context(), r.PathValue("roomId"), r.PathValue("track"), r.PathValue("runId"), index)
		writeSegment(w, segment, err)
	})
}

func writeSegment(w http.ResponseWriter, segment *stream.Segment, err error) {
	var runError *stream.RunError
	switch {
	case err == nil:
	case errors.Is(err, stream.ErrEndOfTrack):
		w.WriteHeader(http.StatusNoContent)
		return
	case errors.Is(err, stream.ErrRunReplaced):
		writeError(w, http.StatusConflict, "run_replaced", "Room đã chuyển sang chỗ khác trong phim.")
		return
	case errors.Is(err, stream.ErrOutOfWindow):
		writeError(w, http.StatusGone, "out_of_window", "Đoạn này không còn giữ; nhảy tới vị trí của Room.")
		return
	case errors.Is(err, stream.ErrTimelineMismatch):
		writeError(w, http.StatusBadGateway, "timeline_mismatch", "Thời gian của luồng không khớp file gốc nên không phát.")
		return
	case errors.As(err, &runError):
		writeError(w, http.StatusBadGateway, "run_failed", "ffmpeg không tạo được luồng từ file này.")
		return
	default:
		writeError(w, http.StatusServiceUnavailable, "segment_pending", "Đoạn chưa sẵn sàng.")
		return
	}
	defer segment.File.Close()
	header := w.Header()
	header.Set("Content-Type", "video/mp4")
	header.Set(headerRunID, segment.RunID)
	header.Set(headerSegment, strconv.Itoa(segment.Index))
	header.Set(headerStartMs, strconv.FormatInt(segment.StartMs, 10))
	header.Set(headerEndMs, strconv.FormatInt(segment.EndMs, 10))
	header.Set(headerKeyframe, strconv.FormatBool(segment.Keyframe))
	if segment.Slow {
		header.Set(headerSlow, "true")
	}
	if info, err := segment.File.Stat(); err == nil {
		header.Set("Content-Length", strconv.FormatInt(info.Size(), 10))
	}
	_, _ = io.Copy(w, segment.File)
}
