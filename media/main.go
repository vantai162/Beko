package main

import (
	"crypto/rand"
	"log"
	"net/http"
	"os"
	"strconv"
	"time"

	"github.com/vantai162/Beko/media/internal/analysis"
	"github.com/vantai162/Beko/media/internal/api"
	"github.com/vantai162/Beko/media/internal/encode"
)

// Ghi đè lúc build: -ldflags "-X main.version=...".
var version = "dev"

func main() {
	addr := os.Getenv("BEKO_MEDIA_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	health := api.Health{BootID: rand.Text(), Version: version}
	analyzer := api.NewAnalysisCache(analysis.DefaultTools(os.Getenv), time.Now)
	backend := api.EncodeBackendFromEnv(os.Getenv)
	slots := 1
	if raw := os.Getenv("BEKO_ENCODE_SLOTS"); raw != "" {
		if parsed, err := strconv.Atoi(raw); err == nil && parsed > 0 {
			slots = parsed
		}
	}
	runner := encode.NewRunner(os.Getenv("BEKO_FFMPEG"))
	log.Printf("media server %s, bootId %s, nghe ở %s, backend %s", health.Version, health.BootID, addr, backend)
	handler := api.NewHandlerWithPreEncode(health, analyzer, runner, backend, slots)
	log.Fatal(http.ListenAndServe(addr, handler))
}
