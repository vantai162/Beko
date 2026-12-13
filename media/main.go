package main

import (
	"crypto/rand"
	"log"
	"net/http"
	"os"

	"github.com/vantai162/Beko/media/internal/api"
)

// Ghi đè lúc build: -ldflags "-X main.version=...".
var version = "dev"

func main() {
	addr := os.Getenv("BEKO_MEDIA_ADDR")
	if addr == "" {
		addr = ":8080"
	}
	health := api.Health{BootID: rand.Text(), Version: version}
	log.Printf("media server %s, bootId %s, nghe ở %s", health.Version, health.BootID, addr)
	log.Fatal(http.ListenAndServe(addr, api.NewHandler(health)))
}
