// Command keeper is the Tutela keeper: it watches every loan with an active rule, simulates protect before each
// send, and raises alerts. The main RPC address is TUTELA_KEEPER_RPC_URL. The signing key is read from the file named
// by KEEPER_KEY_FILE, which must be mode 0400. Nothing secret is ever printed.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
	"time"

	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/chaincheck"
	"tutela/backend/internal/config"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/redact"
)

func main() {
	once := flag.Bool("once", false, "run one cycle, print the status of each watched loan and exit")
	interval := flag.Duration("interval", 0, "how often to look for a new block (default TUTELA_KEEPER_POLL_SECONDS, else 1 s)")
	flag.Parse()

	rpcURL, err := config.KeeperRPCURL()
	if err != nil {
		log.Fatal(err)
	}
	env, err := keeper.ReadEnv(os.Getenv)
	if err != nil {
		log.Fatal(err)
	}
	// Second layer after rpcerr.Safe: no RPC address, backup address, heartbeat or alert URL can reach the output.
	// The log node's address is a secret too; it is not in the list of redact.EnvWriter.
	logOut, stdout := redact.EnvWriter(os.Stderr), redact.EnvWriter(os.Stdout)
	for _, u := range env.LogRPCURLs { // each address alone: a list as one secret would not match one address in a line
		logOut, stdout = redact.Writer(logOut, u), redact.Writer(stdout, u)
	}
	log.SetOutput(logOut)

	key, err := keeper.LoadKey(env.KeyFile)
	if err != nil {
		log.Fatal(err)
	}
	cfg, err := config.Load(config.Root())
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()

	perRequest := keeper.DefaultCallTimeout
	if env.CallTimeout > 0 {
		perRequest = env.CallTimeout
	}
	urls := []string{rpcURL}
	if env.BackupRPCURL != "" {
		urls = append(urls, env.BackupRPCURL)
	}
	var clients []*rpc.Client
	for _, u := range urls {
		client, err := keeper.DialClient(ctx, u, perRequest)
		if err != nil {
			log.Fatal("rpc dial failed")
		}
		defer client.Close()
		if summary, err := chaincheck.Verify(ctx, client, cfg, chaincheck.Env{}); err != nil {
			log.Fatal(err)
		} else if len(clients) == 0 {
			log.Print(summary)
		}
		clients = append(clients, client)
	}
	// The optional log node answers eth_getLogs only (see keeper.LogRPCVar; a list, tried in order). They are not main nodes: it is never counted
	// among them and never used for a send or any other read.
	var logClients []*rpc.Client
	for i, u := range env.LogRPCURLs {
		client, err := keeper.DialClient(ctx, u, perRequest)
		if err != nil {
			log.Fatalf("log rpc %d dial failed", i+1)
		}
		defer client.Close()
		logClients = append(logClients, client)
	}
	if err := loan.RequireGuard(ctx, ethclient.NewClient(clients[0]), cfg); err != nil {
		log.Fatal(err)
	}
	chain, err := keeper.NewChain(ctx, clients, cfg, key)
	if err != nil {
		log.Fatalf("keeper: %v", err)
	}
	chain.SetLogClients(logClients)
	log.Printf("keeper account %s, %d RPC node(s), %d log-only node(s)", crypto.PubkeyToAddress(key.PublicKey).Hex(), len(clients), len(logClients))

	set := keeper.DefaultSettings()
	if env.WaitBlocks > 0 {
		set.WaitBlocks = env.WaitBlocks
	}
	if env.LogRange > 0 {
		set.ScanRange = env.LogRange
	}
	if env.CycleTimeout > 0 {
		chain.SetCycleTimeout(env.CycleTimeout)
		set.CycleTimeout = env.CycleTimeout
	}
	if env.MaxCost != nil {
		chain.SetMaxCostWei(env.MaxCost)
	}
	if env.LowGasWei != nil {
		set.LowGasWei = env.LowGasWei
	}
	for _, name := range env.Missing() {
		log.Printf("%s is not set: that channel is off", name)
	}
	var alerts keeper.Alerter
	if env.AlertURL != "" {
		alerts = keeper.NewWebhookAlerter(env.AlertURL, 10*time.Second)
	}
	var beat keeper.Heartbeater
	if env.HeartbeatURL != "" {
		beat = keeper.NewHTTPHeartbeat(env.HeartbeatURL, 10*time.Second)
	}
	chain.CheckLogRange(ctx, set.ScanRange, log.Printf)
	if *interval == 0 {
		*interval = time.Second
		if env.Poll > 0 {
			*interval = env.Poll
		}
	}
	k := keeper.New(chain, set, alerts, beat, log.Printf)
	if *once {
		// A send is mined by the next block: run cycles until nothing is in flight, at most 12. At the cap with a transaction
		// still in flight the exit code is 1.
		runErr := k.RunOnce(ctx, 12, 700*time.Millisecond)
		for _, b := range k.Watched() {
			s := k.Status(b)
			fmt.Fprintf(stdout, "loan %s: %s %s\n", b.Hex(), s.Kind, s.Detail)
		}
		if runErr != nil {
			log.Print(runErr)
			os.Exit(1)
		}
		return
	}
	k.Run(ctx, *interval)
}
