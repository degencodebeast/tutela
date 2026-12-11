package main

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"sort"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loadcheck"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/server"
)

// httpRequestsOf makes one API call on a fresh server against one stub node and returns the HTTP requests that reached the node, by method, and the calls that
// went inside aggregate3 batches.
func httpRequestsOf(t *testing.T, route string) (requests map[string]int, batched map[string]int, total int) {
	t.Helper()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Guard = common.HexToAddress("0xa1")
	cfg.Mode = config.ModeMainnet
	node := loadcheck.NewNode("only", 0, loan.SelectorNames(cfg.GuardABI))
	stub := httptest.NewServer(node)
	defer stub.Close()
	client, err := newRPCClient(context.Background(), []string{stub.URL}, cfg, nodeguard.NewRegistry(nodeguard.DefaultBurst, nodeguard.DefaultPaceWait))
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	api := httptest.NewServer(server.New(cfg, loan.NewReader(client, cfg)))
	defer api.Close()
	resp, err := http.Get(api.URL + route)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	_ = resp.Body.Close()
	if resp.StatusCode != http.StatusOK {
		t.Fatalf("%s answered %d", route, resp.StatusCode)
	}
	requests, batched = map[string]int{}, map[string]int{}
	for m, n := range node.Stats().ByMethod {
		if name, ok := strings.CutPrefix(m, "  batched:"); ok {
			batched[name] += n
			continue
		}
		requests[m] = n
		total += n
	}
	return requests, batched, total
}

func show(m map[string]int) string {
	var out []string
	for k, v := range m {
		out = append(out, k+" x"+itoaInt(v))
	}
	sort.Strings(out)
	return strings.Join(out, ", ")
}

func itoaInt(n int) string {
	if n == 0 {
		return "0"
	}
	var b []byte
	for ; n > 0; n /= 10 {
		b = append([]byte{byte('0' + n%10)}, b...)
	}
	return string(b)
}

// One guard read and one estimate: every HTTP request that reaches the node, by method. One aggregate3 is exactly one HTTP request. Nothing fans out per page load:
// no eth_blockNumber, no eth_chainId, no per-call extra read.
func TestHTTPRequestsOfOneGuardReadAndOneEstimate(t *testing.T) {
	who := "0x00000000000000000000000000000000000b0b02"
	for _, c := range []struct {
		name, route string
		maxTotal    int
	}{
		{"guard read", "/api/guard/" + who, 10},
		{"estimate", "/api/estimate/" + who + "?reserve=5&trigger=1150000000000000000&target=1300000000000000000", 11},
		{"loan read", "/api/loan/" + who, 2},
	} {
		requests, batched, total := httpRequestsOf(t, c.route)
		t.Logf("%s: %d HTTP requests: %s. Inside the aggregate3 requests: %s", c.name, total, show(requests), show(batched))
		for m := range requests {
			if m == "eth_blockNumber" || m == "eth_chainId" || m == "net_version" {
				t.Errorf("%s: an extra %s per page load", c.name, m)
			}
		}
		if n := requests["eth_call:aggregate3"]; n > 0 {
			sub := 0
			for _, v := range batched {
				sub += v
			}
			if sub < n {
				t.Errorf("%s: %d aggregate3 requests carry only %d calls", c.name, n, sub)
			}
		}
		if total > c.maxTotal {
			t.Errorf("%s: %d HTTP requests, want at most %d", c.name, total, c.maxTotal)
		}
	}
}
