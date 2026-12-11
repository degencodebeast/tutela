package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/chaincheck"
	"tutela/backend/internal/config"
	"tutela/backend/internal/nodeguard"
)

// chainNode is a mainnet-like stub node: it answers the start check and reads, counts the reads, and can be down, hang, or sit on another chain.
type chainNode struct {
	mu      sync.Mutex
	chainID int
	down    bool
	hang    chan struct{} // when set and not closed, a call waits for it
	checks  int           // calls of the start check (chain id, version, node info, heads)
	reads   int           // eth_call and eth_getCode
	heads   int
}

func (n *chainNode) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	n.mu.Lock()
	down, hang := n.down, n.hang
	n.mu.Unlock()
	if hang != nil {
		select {
		case <-hang:
		case <-r.Context().Done():
			return
		}
	}
	if down {
		http.Error(w, "down", http.StatusServiceUnavailable)
		return
	}
	var req struct {
		ID     json.RawMessage `json:"id"`
		Method string          `json:"method"`
	}
	_ = json.Unmarshal(raw, &req)
	n.mu.Lock()
	result := `"0x"`
	switch req.Method {
	case "eth_chainId":
		n.checks++
		result = fmt.Sprintf(`"0x%x"`, n.chainID)
	case "web3_clientVersion":
		n.checks++
		result = `"Geth/v1.14"`
	case "anvil_nodeInfo":
		n.checks++
		n.mu.Unlock()
		_, _ = fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"error":{"code":-32601,"message":"method not found"}}`, req.ID)
		return
	case "eth_getBlockByNumber":
		n.checks++
		n.heads++
		result = fmt.Sprintf(`{"number":"0x%x","timestamp":"0x%x"}`, 1000+5*n.heads, time.Now().Unix())
	case "eth_call":
		n.reads++
		result = `"0x` + strings.Repeat("00", 32) + `"`
	case "eth_getCode":
		n.reads++
		result = `"0x6080"`
	}
	n.mu.Unlock()
	_, _ = fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"result":%s}`, req.ID, result)
}

func (n *chainNode) counts() (checks, reads int) {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.checks, n.reads
}

func mainnetCfg() config.Config {
	return config.Config{Mode: config.ModeMainnet, ChainID: 8453, Guard: common.HexToAddress("0xa1")}
}

func fastStart(nodeTimeout time.Duration) startOptions {
	return startOptions{nodeTimeout: nodeTimeout, check: chaincheck.Env{Sleep: func(context.Context, time.Duration) error { return nil }}, logf: func(string, ...any) {}}
}

func serve(t *testing.T, n http.Handler) *httptest.Server {
	t.Helper()
	s := httptest.NewServer(n)
	t.Cleanup(s.Close)
	return s
}

func readOnce(t *testing.T, ctx context.Context, urls []string, cfg config.Config, gate *nodeguard.Gate, pacers *nodeguard.Registry) error {
	t.Helper()
	client, err := newRPCClient(ctx, urls, cfg, pacers, func(o *nodeguard.Options) { o.Gate = gate })
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	var out string
	return client.CallContext(nodeguard.WithSession(ctx), &out, "eth_call", map[string]string{"to": "0x00000000000000000000000000000000000000a1", "input": "0x01020304"}, "latest")
}

// The start survives a node 1 that is down: node 2 passes its own check and serves.
func TestStart_node1Closed_node2Serves(t *testing.T) {
	dead := httptest.NewServer(http.NotFoundHandler())
	deadURL := dead.URL
	dead.Close()
	two := &chainNode{chainID: 8453}
	urls := []string{deadURL, serve(t, two).URL}
	pacers := nodeguard.NewRegistry(0, 0)
	gate := nodeguard.NewGate(2)
	var lines []string
	opts := fastStart(5 * time.Second)
	opts.logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	if _, err := startNodes(context.Background(), urls, mainnetCfg(), gate, pacers, opts); err != nil {
		t.Fatalf("the start must pass with node 1 closed: %v", err)
	}
	if gate.IsOpen(0) || !gate.IsOpen(1) {
		t.Fatalf("gate: node 1 open %v, node 2 open %v", gate.IsOpen(0), gate.IsOpen(1))
	}
	if err := readOnce(t, context.Background(), urls, mainnetCfg(), gate, pacers); err != nil {
		t.Fatalf("a read must be served by node 2: %v", err)
	}
	if _, reads := two.counts(); reads != 1 {
		t.Fatalf("node 2 served %d reads, want 1", reads)
	}
	joined := strings.Join(lines, "\n")
	if !strings.Contains(joined, "node 1") || strings.Contains(joined, deadURL) || strings.Contains(joined, "127.0.0.1") {
		t.Fatalf("the log must name the skipped node by position and never an address: %q", joined)
	}
}

// A node 1 that accepts and never answers: the start passes within the node limit (12 s by default, here shortened) and never waits on it for ever.
func TestStart_node1Hangs_theStartPassesInTime(t *testing.T) {
	if startNodeTimeout > 15*time.Second {
		t.Fatalf("the limit of one node's check is %s: the start must pass within about 15 s", startNodeTimeout)
	}
	hang := make(chan struct{})
	t.Cleanup(func() { close(hang) })
	one := &chainNode{chainID: 8453, hang: hang}
	two := &chainNode{chainID: 8453}
	urls := []string{serve(t, one).URL, serve(t, two).URL}
	pacers := nodeguard.NewRegistry(0, 0)
	gate := nodeguard.NewGate(2)
	begun := time.Now()
	if _, err := startNodes(context.Background(), urls, mainnetCfg(), gate, pacers, fastStart(700*time.Millisecond)); err != nil {
		t.Fatalf("the start must pass with node 1 hanging: %v", err)
	}
	if d := time.Since(begun); d > 3*time.Second {
		t.Fatalf("the start took %s", d)
	}
	if gate.IsOpen(0) || !gate.IsOpen(1) {
		t.Fatal("node 1 must be held out, node 2 open")
	}
}

// No node passes: the start is refused.
func TestStart_noNodePasses_refusesTheStart(t *testing.T) {
	wrong := &chainNode{chainID: 1}
	urls := []string{serve(t, wrong).URL}
	if _, err := startNodes(context.Background(), urls, mainnetCfg(), nodeguard.NewGate(1), nodeguard.NewRegistry(0, 0), fastStart(time.Second)); err == nil {
		t.Fatal("the only node is on chain id 1: the start must be refused")
	} else if strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("the error shows an address: %v", err)
	}
}

// A node that was down at the start and comes back is held out until it passes ITS OWN checks: on the wrong chain id it never serves a read; on 8453 it serves,
// but only after the check passed.
func TestStart_aNodeThatComesBack_serversOnlyAfterItsOwnCheckPasses(t *testing.T) {
	one := &chainNode{chainID: 1, down: true}
	two := &chainNode{chainID: 8453}
	urls := []string{serve(t, one).URL, serve(t, two).URL}
	pacers := nodeguard.NewRegistry(0, 0)
	gate := nodeguard.NewGate(2)
	opts := fastStart(time.Second)
	if _, err := startNodes(context.Background(), urls, mainnetCfg(), gate, pacers, opts); err != nil {
		t.Fatal(err)
	}
	ctx, stop := context.WithCancel(context.Background())
	defer stop()
	go recheckNodes(ctx, urls, mainnetCfg(), gate, pacers, opts, 40*time.Millisecond)

	one.mu.Lock()
	one.down = false // it comes back, on chain id 1
	one.mu.Unlock()
	time.Sleep(400 * time.Millisecond)
	for i := 0; i < 5; i++ {
		if err := readOnce(t, ctx, urls, mainnetCfg(), gate, pacers); err != nil {
			t.Fatalf("node 2 must serve every read: %v", err)
		}
	}
	checks, reads := one.counts()
	if reads != 0 {
		t.Fatalf("node 1 on the wrong chain served %d reads", reads)
	}
	if checks == 0 {
		t.Fatal("the node was never re-checked")
	}
	if gate.IsOpen(0) {
		t.Fatal("node 1 on chain id 1 passed its check")
	}

	one.mu.Lock()
	one.chainID = 8453 // now on the right chain
	one.mu.Unlock()
	deadline := time.Now().Add(3 * time.Second)
	for !gate.IsOpen(0) && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if !gate.IsOpen(0) {
		t.Fatal("node 1 on chain id 8453 never passed its check")
	}
	time.Sleep(700 * time.Millisecond) // the checks used node 1's slots: its bucket fills again, or the read would overflow to node 2 by design
	if err := readOnce(t, ctx, urls, mainnetCfg(), gate, pacers); err != nil {
		t.Fatal(err)
	}
	if _, reads := one.counts(); reads != 1 {
		t.Fatalf("after its check passed node 1 is the first choice: it served %d reads", reads)
	}
}
