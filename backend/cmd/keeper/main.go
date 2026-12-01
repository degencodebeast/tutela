// Command keeper is the keeper stub: it calls protect once for one loan on the local fork.
// RPC from TUTELA_RPC_URL (never printed).
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/loan"
)

func main() {
	borrowerFlag := flag.String("borrower", "", "loan address to protect")
	flag.Parse()
	if !common.IsHexAddress(*borrowerFlag) {
		log.Fatal("-borrower must be an address")
	}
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
	result, err := keeper.ProtectOnce(ctx, client, cfg, common.HexToAddress(*borrowerFlag))
	if err != nil {
		log.Fatalf("protect failed: %v", err) // RPC errors are already made safe where each RPC call returns
	}
	if result.RevertReason != "" {
		fmt.Printf("protect not sent: simulated call reverts with %s\n", result.RevertReason)
		os.Exit(2)
	}
	fmt.Printf("protect sent: %s\n", result.TxHash.Hex())
}
