// Command stage puts one loan under the trigger on the local fork and prints its address.
// RPC from TUTELA_RPC_URL (never printed); it refuses any node that is not Anvil.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"math/big"
	"os"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/redact"
)

func main() {
	// A second page test needs its own loan, so it never changes the loan of the walking path.
	borrowerFlag := flag.String("borrower", fork.BorrowerAccount.Hex(), "address to stage (an Anvil dev account, so the page test can sign for it)")
	walletStock := flag.String("wallet-stock", "", "stage a new borrower instead of a loan: this many NVDAc units (8 decimals) in the wallet, no deposit, no debt")
	arm := flag.Bool("arm", false, "also turn the guard on for the staged loan: the page's default rule (1.15, 1.25) and the three approvals, with no signature (fork only)")
	keyFile := flag.String("keeper-key-file", "", "make a fresh random keeper key in this new file under the OS temp folder (mode 0400), fund its account on the fork and print the address; stages nothing else (fork only)")
	removeKey := flag.String("remove-keeper-key", "", "delete a keeper key file made with -keeper-key-file, and its folder")
	flag.Parse()
	if *removeKey != "" {
		if err := fork.RemoveKeeperKey(*removeKey); err != nil {
			log.Fatal(err)
		}
		return
	}
	if *keyFile != "" {
		keeperKey(*keyFile)
		return
	}
	if !common.IsHexAddress(*borrowerFlag) {
		log.Fatal("borrower is not an address")
	}
	rpcURL, err := config.RPCURL()
	if err != nil {
		log.Fatal(err)
	}
	// Second layer after rpcerr.Safe: nothing this process writes can carry the RPC address.
	log.SetOutput(redact.EnvWriter(os.Stderr))
	stdout := redact.EnvWriter(os.Stdout)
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
	if *walletStock != "" {
		units, ok := new(big.Int).SetString(*walletStock, 10)
		if !ok || units.Sign() <= 0 {
			log.Fatal("wallet-stock is not a positive whole number")
		}
		account := common.HexToAddress(*borrowerFlag)
		if err := fork.StageWallet(ctx, client, config.Root(), cfg, account, units); err != nil {
			log.Fatalf("stage wallet: %v", err)
		}
		fmt.Fprintln(stdout, account.Hex())
		return
	}
	borrower, err := fork.StageLoan(ctx, client, config.Root(), cfg, common.HexToAddress(*borrowerFlag), fork.StagedHealthFactor)
	if err != nil {
		log.Fatalf("stage: %v", err) // RPC errors went through rpcerr.Safe at each call
	}
	if *arm {
		if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
			log.Fatalf("arm: %v", err)
		}
	}
	fmt.Fprintln(stdout, borrower.Hex())
}

// keeperKey makes the keeper's key file for a fork run. The key exists only in that file.
func keeperKey(path string) {
	rpcURL, err := config.RPCURL()
	if err != nil {
		log.Fatal(err)
	}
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
	addr, err := fork.NewKeeperKey(ctx, client, cfg, path)
	if err != nil {
		log.Fatalf("keeper key: %v", err)
	}
	fmt.Fprintln(redact.EnvWriter(os.Stdout), addr.Hex())
}
