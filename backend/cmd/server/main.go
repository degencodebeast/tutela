// Command server serves the API the page reads. RPC from TUTELA_SERVER_RPC_URL (never printed); every request needs the bearer token.
// Only GET /livez answers without it. The flag -healthcheck calls /livez on the listen address and exits 0 or 1.
package main

import (
	"context"
	"flag"
	"fmt"
	"log"
	"net/http"
	"net/url"
	"os"
	"time"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/chaincheck"
	"tutela/backend/internal/config"
	"tutela/backend/internal/gap"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/logindex"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/redact"
	"tutela/backend/internal/server"
	"tutela/backend/internal/weekend"
)

func listenAddr() string {
	if addr := os.Getenv("TUTELA_SERVER_ADDR"); addr != "" {
		return addr
	}
	return "127.0.0.1:8080"
}

// rpcCallTimeout is the limit of one RPC call. A start check or poll has its own, shorter limit on top.
const rpcCallTimeout = 30 * time.Second

// startCheckTimeout is the limit of the whole start check. TUTELA_START_CHECK_TIMEOUT can only shorten it (the
// start-path test uses that); a value that is garbage, zero, negative or 30 s or more gives the 30 s default.
func startCheckTimeout() time.Duration {
	d, err := time.ParseDuration(os.Getenv("TUTELA_START_CHECK_TIMEOUT"))
	if err != nil {
		return chaincheck.DefaultStartTimeout
	}
	return chaincheck.ClampStartTimeout(d)
}

// newRPCClient dials the first node of the list through the node guard. Every RPC call has a limit: a provider that never answers cannot hang a request or the
// start. The node answers 429 when asked too often. The guard shares identical reads in flight, keeps market reads for 2 s (never a check's), backs off with
// jitter after a 429, and uses the next node of the list when one fails (package nodeguard). tune lets a test change the guard's options (a clock).
func newRPCClient(ctx context.Context, rpcURLs []string, cfg config.Config, pacers *nodeguard.Registry, tune ...func(*nodeguard.Options)) (*rpc.Client, error) {
	rates, err := config.ServerRPCRates(len(rpcURLs))
	if err != nil {
		return nil, err
	}
	var nodes []*url.URL
	for _, raw := range rpcURLs {
		u, _ := url.Parse(raw) // checked by ServerRPCURLs
		nodes = append(nodes, u)
	}
	opts := nodeguard.Options{CacheTTL: 2 * time.Second, IsMarketRead: loan.IsMarketCall, Nodes: nodes, NodeRPS: rates, Registry: pacers,
		Batch: &nodeguard.BatchOptions{Batchable: loan.NewBatchable(cfg.GuardABI)}}
	if cfg.Mode == config.ModeMainnet {
		// One try of one node may take 3 s: a node that hangs rests and the read moves on within the page's 8 s. The fork keeps its longer limit (a cold fork read takes 7 s).
		opts.TryTimeout = 3 * time.Second
	}
	for _, t := range tune {
		t(&opts)
	}
	guarded := nodeguard.New(http.DefaultTransport, opts)
	return rpc.DialOptions(ctx, rpcURLs[0], rpc.WithHTTPClient(&http.Client{Timeout: rpcCallTimeout, Transport: guarded}))
}

func main() {
	healthcheck := flag.Bool("healthcheck", false, "call /livez on the listen address and exit 0 (live) or 1")
	flag.Parse()
	if *healthcheck {
		if err := server.Healthcheck(context.Background(), listenAddr()); err != nil {
			log.Print("healthcheck failed: ", err)
			os.Exit(1)
		}
		return
	}

	rpcURLs, err := config.ServerRPCURLs()
	if err != nil {
		log.Fatalf("start failed: %v", err)
	}
	// Second layer after rpcerr.Safe: nothing this process writes can carry the RPC address.
	log.SetOutput(redact.EnvWriter(os.Stderr))
	cfg, err := config.Load(config.Root())
	if err != nil {
		log.Fatalf("start failed, config: %v", err)
	}
	ctx := context.Background()
	// One bucket for each node address: the guard and the log index (when it uses the same address) are paced together.
	pacers := nodeguard.NewRegistry(nodeguard.DefaultBurst, nodeguard.DefaultPaceWait)
	// Each node must pass its OWN chain checks before it serves a read: until then it is held out of the node choice (also a node that was down at the start and
	// comes back later). The start is refused only when no node passes.
	gate := nodeguard.NewGate(len(rpcURLs))
	client, err := newRPCClient(ctx, rpcURLs, cfg, pacers, func(o *nodeguard.Options) { o.Gate = gate })
	if err != nil {
		if _, paceErr := config.ServerRPCRates(len(rpcURLs)); paceErr != nil {
			log.Fatalf("start failed: %v", paceErr)
		}
		log.Fatal("start failed: rpc dial failed")
	}
	startOpts := startOptions{check: chaincheck.Env{StartTimeout: startCheckTimeout()}, logf: log.Printf}
	if len(rpcURLs) > 1 {
		startOpts.nodeTimeout = startNodeTimeout
	}
	startCheck, err := startNodes(ctx, rpcURLs, cfg, gate, pacers, startOpts)
	if err != nil {
		log.Fatalf("start failed, rpc node: %v", err)
	}
	log.Print(startCheck)
	if len(rpcURLs) > 1 {
		go recheckNodes(ctx, rpcURLs, cfg, gate, pacers, startOpts, recheckEvery)
	}
	if cfg.GuardDeployed() {
		guardCtx, cancelGuard := context.WithTimeout(nodeguard.WithSession(ctx), chaincheck.DefaultStartTimeout)
		defer cancelGuard()
		if err := loan.RequireGuard(guardCtx, ethclient.NewClient(client), cfg); err != nil {
			log.Fatalf("start failed: %v", err)
		}
	}
	reader := loan.NewReader(client, cfg)
	if cfg.GuardDeployed() {
		// The log index reads the guard's and the spoke's logs in the background, with the process's own context (never a
		// request's). A loan page reads the index and makes no log query.
		rangeBlocks, err := logRange()
		if err != nil {
			log.Fatalf("start failed: %v", err)
		}
		poll, err := logPoll()
		if err != nil {
			log.Fatalf("start failed: %v", err)
		}
		urls, err := logURLs()
		if err != nil {
			log.Fatalf("start failed: %v", err)
		}
		var logNodes []logindex.Node
		for k, url := range urls {
			name := fmt.Sprintf("log %d", k+1)
			node, err := dialLogNode(ctx, url, pacers)
			if err != nil {
				log.Printf("log index: the %s node is not used: %v", name, err)
				logNodes = append(logNodes, deadNode{}) // keeps the names by place in the list
				continue
			}
			logNodes = append(logNodes, newCheckedNode(node, ethclient.NewClient(client)))
		}
		history := reader.EnableHistory(loan.HistoryOptions{LogNodes: logNodes, Range: rangeBlocks, Poll: poll, Logf: log.Printf})
		go history.Run(nodeguard.WithFeed(ctx)) // its reads through the guard (the main node) go in the pacer's feed group, after the pre-send reads and before the page reads
	}
	addr := listenAddr()
	if cfg.GuardDeployed() {
		log.Printf("server on %s, mode %s, guard %s", addr, cfg.Mode, cfg.Guard.Hex())
	} else {
		log.Printf("server on %s, mode %s, no guard deployed", addr, cfg.Mode)
	}
	apiToken, apiTokenPrevious, err := config.APIToken()
	if err != nil {
		log.Fatalf("start failed: %v", err)
	}
	fork := cfg.Mode == config.ModeFork
	// Fork mode only: a local stub for the perp price API and a fixed clock. Mainnet ignores both values.
	now, err := weekend.ClockFrom(fork, os.Getenv("TUTELA_NOW"))
	if err != nil {
		log.Fatalf("start failed: TUTELA_NOW: %v", err)
	}
	weekendLine := weekend.Service{
		Loans: reader,
		Perp:  weekend.NewPerpClient(weekend.PerpURL(fork, os.Getenv("TUTELA_PERP_API_URL"))),
		Chain: ethclient.NewClient(client),
		Feeds: reader,
		Now:   now,
	}
	gapResult, err := gap.Embedded()
	if err != nil {
		log.Fatalf("start failed: gap history: %v", err)
	}
	gapSource, err := gap.FromResult(gapResult)
	if err != nil {
		log.Fatalf("start failed: gap history: %v", err)
	}
	// The warning before a pause stresses the loan with the largest reopen fall of the same committed result.
	weekendLine.StressMove = weekend.StressFromResult(gapResult)
	api := server.New(cfg, reader, server.WithWeekend(weekendLine), server.WithGaps(gapSource))
	if cfg.Mode == config.ModeMainnet {
		// A live chain can stall (a pinned or frozen node): then the API says "Not ready" and never shows stale data.
		monitor := chaincheck.NewMonitor(client, chaincheck.Env{})
		go monitor.Run(ctx)
		api = server.RequireReady(monitor.Ready, api)
	}
	secured, err := server.RequireBearer(apiToken, apiTokenPrevious, server.WithModeHeader(string(cfg.Mode), api))
	if err != nil {
		log.Fatalf("start failed: %v", err)
	}
	handler := server.WithLivez(secured)
	// The access log is for test runs only (scripts/page-path.sh sets the flag); production never sets it, so no request is recorded.
	if os.Getenv("TUTELA_ACCESS_LOG") == "1" {
		log.SetFlags(log.LstdFlags | log.Lmicroseconds) // test runs correlate this log with the fork log by time
		handler = server.AccessLog(log.Printf, handler)
	}
	srv := &http.Server{Addr: addr, Handler: handler, ReadHeaderTimeout: 10 * time.Second}
	log.Fatal(srv.ListenAndServe())
}
