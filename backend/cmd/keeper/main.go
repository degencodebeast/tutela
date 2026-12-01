// Command keeper is the keeper stub: it calls protect once for one loan on the local fork.
// RPC from TUTELA_KEEPER_RPC_URL (never printed).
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
	"tutela/backend/internal/redact"
)

func main() {
	borrowerFlag := flag.String("borrower", "", "loan address to protect")
	flag.Parse()
	if !common.IsHexAddress(*borrowerFlag) {
		log.Fatal("-borrower must be an address")
	}
	rpcURL, err := config.KeeperRPCURL()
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
	result, err := keeper.ProtectOnce(ctx, client, cfg, common.HexToAddress(*borrowerFlag))
	if err != nil {
		log.Fatalf("protect failed: %v", err) // RPC errors went through rpcerr.Safe at each call
	}
	if result.RevertReason != "" {
		fmt.Fprintf(stdout, "protect not sent: simulated call reverts with %s\n", result.RevertReason)
		os.Exit(2)
	}
	fmt.Fprintf(stdout, "protect sent: %s\n", result.TxHash.Hex())
}
