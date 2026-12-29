package main

import (
	"context"
	"crypto/rand"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"strconv"
	"time"

	"github.com/vantai162/Beko/media/internal/analysis"
	"github.com/vantai162/Beko/media/internal/api"
	"github.com/vantai162/Beko/media/internal/encode"
	"github.com/vantai162/Beko/media/internal/stream"
)

// Ghi đè lúc build: -ldflags "-X main.version=...".
var version = "dev"

func main() {
	addr := os.Getenv("BEKO_MEDIA_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	health := api.Health{BootID: rand.Text(), Version: version}
	tools := analysis.DefaultTools(os.Getenv)
	analyzer := api.NewAnalysisCache(tools, time.Now)
	backend := api.EncodeBackendFromEnv(os.Getenv)
	slots := 1
	if raw := os.Getenv("BEKO_ENCODE_SLOTS"); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			slots = parsed
		}
	}
	runner := encode.NewRunner(os.Getenv("BEKO_FFMPEG"))
	log.Printf("media server %s, bootId %s, nghe ở %s, backend %s", health.Version, health.BootID, addr, backend)
	rooms := newRooms(tools)
	go rooms.Run(context.Background())
	fanoutManager := api.NewFanoutManager(func() int64 { return time.Now().UnixMilli() })
	handler := api.NewHandlerWithPreEncode(health, analyzer, runner, backend, slots, rooms, fanoutManager)
	log.Fatal(http.ListenAndServe(addr, handler))
}

func newRooms(tools analysis.Tools) *stream.Rooms {
	cacheDir := os.Getenv("BEKO_MEDIA_CACHE_DIR")
	if cacheDir == "" {
		cacheDir = filepath.Join(os.TempDir(), "beko-media-cache")
	}
	find := func(ctx context.Context, path, track string, ptsS, lookBackS float64) ([]analysis.Packet, error) {
		return analysis.PacketsAt(ctx, tools, path, track, ptsS, lookBackS)
	}
	rooms, err := stream.NewRooms(cacheDir, time.Now,
		func(ctx context.Context, track encode.Track, path string, seekMs int64) (io.ReadCloser, error) {
			return encode.OpenTrack(ctx, tools.FFmpeg, track, path, seekMs)
		},
		func(ctx context.Context, track encode.Track, path string, seekS, firstS float64) error {
			return stream.CheckTimeline(ctx, find, track, path, seekS, firstS)
		})
	if err != nil {
		log.Fatal(err)
	}
	return rooms
}
