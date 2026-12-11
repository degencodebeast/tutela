package main

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/chaincheck"
	"tutela/backend/internal/config"
	"tutela/backend/internal/nodeguard"
)

// startNodeTimeout is the limit of one node's chain check when the list has more than one node: a node that accepts and never answers is held out after
// this time and the start goes on with the others (the whole start passes in about this time).
const startNodeTimeout = 12 * time.Second

// recheckEvery is how often a node that is held out is checked again.
const recheckEvery = 30 * time.Second

type startOptions struct {
	nodeTimeout time.Duration
	check       chaincheck.Env
	logf        func(format string, args ...any)
}

// checkNode runs the chain checks (the chain id, the fork check or the live-chain check) on ONE node, directly: a client of that node alone, paced by its
// bucket, never through the node choice of the guard. Errors name the check and never an address.
func checkNode(ctx context.Context, rawURL string, cfg config.Config, pacers *nodeguard.Registry, o startOptions) (string, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return "", errors.New("rpc dial failed")
	}
	var transport http.RoundTripper = http.DefaultTransport
	if pacers != nil {
		transport = pacers.Transport(http.DefaultTransport, u, nodeguard.DefaultRPS)
	}
	client, err := rpc.DialOptions(ctx, rawURL, rpc.WithHTTPClient(&http.Client{Timeout: rpcCallTimeout, Transport: transport}))
	if err != nil {
		return "", errors.New("rpc dial failed")
	}
	defer client.Close()
	env := o.check
	if env.StartTimeout <= 0 || (o.nodeTimeout > 0 && o.nodeTimeout < env.StartTimeout) {
		env.StartTimeout = o.nodeTimeout
	}
	return chaincheck.Verify(ctx, client, cfg, env)
}

// startNodes checks every node of the list on its own, at the same time. A node that passes is let into the gate and may serve reads; a node that fails (down,
// hanging, on the wrong chain) is held out, with one log line that names it by position. The start is refused only when no node passes. It returns the
// check line of the first node that passed.
func startNodes(ctx context.Context, urls []string, cfg config.Config, gate *nodeguard.Gate, pacers *nodeguard.Registry, o startOptions) (string, error) {
	type result struct {
		line string
		err  error
	}
	results := make([]result, len(urls))
	var wg sync.WaitGroup
	for i, raw := range urls {
		wg.Add(1)
		go func() {
			defer wg.Done()
			results[i].line, results[i].err = checkNode(ctx, raw, cfg, pacers, o)
		}()
	}
	wg.Wait()
	first := ""
	var firstErr error
	for i, r := range results {
		if r.err != nil {
			o.logf("start check: node %d is held out and serves no read until it passes its check: %v", i+1, r.err)
			if firstErr == nil {
				firstErr = r.err
			}
			continue
		}
		gate.Open(i)
		if first == "" {
			first = r.line
		}
	}
	if first == "" {
		return "", firstErr
	}
	return first, nil
}

// recheckNodes checks the held-out nodes again every interval, until ctx ends. A node that passes is let into the gate.
func recheckNodes(ctx context.Context, urls []string, cfg config.Config, gate *nodeguard.Gate, pacers *nodeguard.Registry, o startOptions, interval time.Duration) {
	tick := time.NewTicker(interval)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-tick.C:
		}
		for i, raw := range urls {
			if gate.IsOpen(i) {
				continue
			}
			if _, err := checkNode(ctx, raw, cfg, pacers, o); err == nil {
				gate.Open(i)
				o.logf("node %d passed its check and serves reads", i+1)
			}
		}
	}
}
