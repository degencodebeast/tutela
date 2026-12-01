// Command stage puts one loan under the trigger on the local fork and prints its address.
// RPC from TUTELA_RPC_URL (never printed); it refuses any node that is not Anvil.
package main

import (
	"context"
	"fmt"
	"log"
	"os"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/redact"
)

func main() {
	rpcURL, err := config.RPCURL()
	if err != nil {
		log.Fatal(err)
	}
	// Second layer after rpcerr.Safe: nothing this process writes can carry the RPC address.
	log.SetOutput(redact.Writer(os.Stderr, rpcURL))
	stdout := redact.Writer(os.Stdout, rpcURL)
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
	borrower, err := fork.StageLoan(ctx, client, config.Root(), cfg, fork.BorrowerAccount, fork.StagedHealthFactor)
	if err != nil {
		log.Fatalf("stage: %v", err) // RPC errors went through rpcerr.Safe at each call
	}
	fmt.Fprintln(stdout, borrower.Hex())
}
