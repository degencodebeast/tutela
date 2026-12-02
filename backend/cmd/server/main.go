// Command server serves the API the page reads. RPC from TUTELA_SERVER_RPC_URL (never printed); every request needs the shared secret header.
package main

import (
	"context"
	"log"
	"net/http"
	"os"
	"time"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/redact"
	"tutela/backend/internal/server"
)

func main() {
	rpcURL, err := config.ServerRPCURL()
	if err != nil {
		log.Fatal(err)
	}
	// Second layer after rpcerr.Safe: nothing this process writes can carry the RPC address.
	log.SetOutput(redact.EnvWriter(os.Stderr))
	cfg, err := config.Load(config.Root())
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	ctx := context.Background()
	client, err := rpc.DialContext(ctx, rpcURL)
	if err != nil {
		log.Fatal("rpc dial failed")
	}
	if err := loan.RequireGuard(ctx, ethclient.NewClient(client), cfg); err != nil {
		log.Fatal(err)
	}
	reader := loan.NewReader(client, cfg)
	addr := os.Getenv("TUTELA_SERVER_ADDR")
	if addr == "" {
		addr = "127.0.0.1:8080"
	}
	log.Printf("server on %s, mode %s, guard %s", addr, cfg.Mode, cfg.Guard.Hex())
	secretName, secretValue, err := config.Secret()
	if err != nil {
		log.Fatal(err)
	}
	handler, err := server.RequireSecret(secretName, secretValue, server.New(cfg, reader))
	if err != nil {
		log.Fatal(err)
	}
	srv := &http.Server{Addr: addr, Handler: server.AccessLog(log.Printf, handler), ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
