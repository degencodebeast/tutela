// Command server serves the API the page reads. RPC from TUTELA_RPC_URL (never printed).
package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

func main() {
	cfg, err := config.Load(config.Root())
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	rpcURL, err := config.RPCURL()
	if err != nil {
		log.Fatal(err)
	}
	reader, err := loan.Dial(context.Background(), rpcURL, cfg)
	if err != nil {
		log.Fatal(err)
	}
	addr := os.Getenv("TUTELA_SERVER_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	log.Printf("server on %s, mode %s, guard %s", addr, cfg.Mode, cfg.Guard.Hex())
	srv := &http.Server{Addr: addr, Handler: server.New(cfg, reader), ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
