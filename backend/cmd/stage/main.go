// Command stage puts one loan under the trigger on the local fork and prints its address.
// RPC from TUTELA_RPC_URL (never printed); it refuses any node that is not Anvil.
package main

import (
	"context"
	"fmt"
	"log"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/loan"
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
		log.Fatalf("stage: %v", err) // RPC errors are already made safe where each RPC call returns
	}
	fmt.Println(borrower.Hex())
}
