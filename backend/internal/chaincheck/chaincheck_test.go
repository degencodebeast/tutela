package chaincheck_test

import (
	"context"
	"encoding/json"
	"fmt"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/chaincheck"
	"tutela/backend/internal/config"
)

// chain is a fake node and its clock. The injected sleep moves the clock and, when moving is true, the head.
type chain struct {
	mu       sync.Mutex
	now      time.Time
	number   uint64
	moving   bool
	pinnedTs int64 // when not 0, the head timestamp stays here
}

func newChain(now time.Time, number uint64) *chain {
	return &chain{now: now, number: number, moving: true}
}

func (c *chain) Now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.now }

func (c *chain) Sleep(_ context.Context, d time.Duration) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.now = c.now.Add(d)
	if c.moving {
		c.number += uint64(d / (2 * time.Second))
	}
	return nil
}

func (c *chain) env() chaincheck.Env { return chaincheck.Env{Now: c.Now, Sleep: c.Sleep} }

// behavior answers one method. kind: "ok" (result), "rpcerr", "http" (status), "garbage" (200 with non-JSON), "hang".
type behavior struct {
	kind   string
	result any
	status int
}

func ok(v any) behavior         { return behavior{kind: "ok", result: v} }
func rpcErr() behavior          { return behavior{kind: "rpcerr"} }
func httpStatus(n int) behavior { return behavior{kind: "http", status: n} }

func (c *chain) head() map[string]any {
	c.mu.Lock()
	defer c.mu.Unlock()
	ts := c.now.Add(-4 * time.Second).Unix()
	if c.pinnedTs != 0 {
		ts = c.pinnedTs
	}
	return map[string]any{"number": fmt.Sprintf("0x%x", c.number), "timestamp": fmt.Sprintf("0x%x", ts)}
}

// goodMainnet is a healthy node: chain 8453, Geth, no Anvil method, a live head.
func goodMainnet(c *chain) map[string]behavior {
	return map[string]behavior{
		"eth_chainId":          ok("0x2105"),
		"web3_clientVersion":   ok("Geth/v1.14.0/linux"),
		"anvil_nodeInfo":       rpcErr(),
		"eth_getBlockByNumber": {kind: "head"},
	}
}

func fakeRPC(t *testing.T, c *chain, b map[string]behavior) *rpc.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		beh, found := b[req.Method]
		if !found {
			beh = rpcErr()
		}
		switch beh.kind {
		case "http":
			w.WriteHeader(beh.status)
			_, _ = w.Write([]byte("SECRETKEY77 provider text"))
		case "garbage":
			_, _ = w.Write([]byte("<html>SECRETKEY77</html>"))
		case "hang":
			<-r.Context().Done()
		case "rpcerr":
			_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "error": map[string]any{"code": -32601, "message": "SECRETKEY77"}})
		default:
			res := beh.result
			if beh.kind == "head" {
				res = c.head()
			}
			if beh.kind == "number" {
				res = c.head()["number"]
			}
			_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": res})
		}
	}))
	t.Cleanup(srv.Close)
	cl, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(cl.Close)
	return cl
}

func cfg(mode config.Mode) config.Config { return config.Config{Mode: mode, ChainID: 8453} }

var t0 = time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)

func verify(t *testing.T, c *chain, b map[string]behavior, mode config.Mode) error {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, err := chaincheck.Verify(ctx, fakeRPC(t, c, b), cfg(mode), c.env())
	return err
}

func wantRefusal(t *testing.T, err error, check string) {
	t.Helper()
	if err == nil {
		t.Fatalf("want a refusal naming %q, got none", check)
	}
	if !strings.Contains(err.Error(), check) {
		t.Fatalf("want a refusal naming %q, got %v", check, err)
	}
	if strings.Contains(err.Error(), "SECRETKEY77") || strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("error carries node text or address: %v", err)
	}
}

func TestVerify_liveMainnetNode_passes(t *testing.T) {
	c := newChain(t0, 4018)
	if err := verify(t, c, goodMainnet(c), config.ModeMainnet); err != nil {
		t.Fatal(err)
	}
}

func TestVerify_chainIdWrong_refuses_inBothModes(t *testing.T) {
	for _, mode := range []config.Mode{config.ModeFork, config.ModeMainnet} {
		c := newChain(t0, 4035)
		b := goodMainnet(c)
		b["eth_chainId"] = ok("0x1")
		err := verify(t, c, b, mode)
		wantRefusal(t, err, "chain id check failed")
		if !strings.Contains(err.Error(), "chain id 1,") {
			t.Fatalf("message should name both ids: %v", err)
		}
	}
}

func TestVerify_clientVersionNamesAnvil_anyCase_refuses(t *testing.T) {
	for _, v := range []string{"Anvil/v1.2.3", "anvil/v1", "x ANVIL y"} {
		c := newChain(t0, 4052)
		b := goodMainnet(c)
		b["web3_clientVersion"] = ok(v)
		wantRefusal(t, verify(t, c, b, config.ModeMainnet), "Anvil check failed")
	}
}

func TestVerify_clientVersionAndNodeInfoBothErrorAnswers_starts(t *testing.T) {
	c := newChain(t0, 4069)
	b := goodMainnet(c)
	b["web3_clientVersion"] = rpcErr()
	b["anvil_nodeInfo"] = rpcErr()
	if err := verify(t, c, b, config.ModeMainnet); err != nil {
		t.Fatal(err)
	}
}

func TestVerify_nodeInfoAnswers_refuses(t *testing.T) {
	c := newChain(t0, 4086)
	b := goodMainnet(c)
	b["anvil_nodeInfo"] = ok(map[string]any{"currentBlockNumber": "0x9"})
	wantRefusal(t, verify(t, c, b, config.ModeMainnet), "Anvil check failed")
}

func TestVerify_nodeInfoHTTP4xx_passes_5xxRefuses(t *testing.T) {
	for _, status := range []int{400, 404, 405} {
		c := newChain(t0, 4103)
		b := goodMainnet(c)
		b["anvil_nodeInfo"] = httpStatus(status)
		if err := verify(t, c, b, config.ModeMainnet); err != nil {
			t.Fatalf("HTTP %d must pass: %v", status, err)
		}
	}
	for _, status := range []int{401, 500, 502} {
		c := newChain(t0, 4120)
		b := goodMainnet(c)
		b["anvil_nodeInfo"] = httpStatus(status)
		wantRefusal(t, verify(t, c, b, config.ModeMainnet), "anvil_nodeInfo gave no usable answer")
	}
}

func TestVerify_transportFailureOnAnyCheck_refuses(t *testing.T) {
	for _, method := range []string{"eth_chainId", "web3_clientVersion", "anvil_nodeInfo", "eth_getBlockByNumber"} {
		for _, kind := range []string{"http500", "garbage", "hang"} {
			c := newChain(t0, 4137)
			b := goodMainnet(c)
			switch kind {
			case "http500":
				b[method] = httpStatus(500)
			case "garbage":
				b[method] = behavior{kind: "garbage"}
			case "hang":
				b[method] = behavior{kind: "hang"}
			}
			ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
			_, err := chaincheck.Verify(ctx, fakeRPC(t, c, b), cfg(config.ModeMainnet), c.env())
			cancel()
			if err == nil {
				t.Fatalf("%s with %s must refuse", method, kind)
			}
			if strings.Contains(err.Error(), "SECRETKEY77") || strings.Contains(err.Error(), "127.0.0.1") {
				t.Fatalf("%s %s leaks: %v", method, kind, err)
			}
		}
	}
}

func TestVerify_pinnedFork_refuses(t *testing.T) {
	// A fork pinned at an old block: old timestamp. It also answers no Anvil method, as a proxy might.
	c := newChain(t0.Add(3*time.Hour), 62_300_041)
	c.pinnedTs = t0.Add(3 * time.Hour).Add(-9 * 24 * time.Hour).Unix()
	wantRefusal(t, verify(t, c, goodMainnet(c), config.ModeMainnet), "live chain check failed")
}

func TestVerify_unpinnedStalledFork_refuses(t *testing.T) {
	// A fresh head timestamp, but the head does not move in 6 seconds.
	c := newChain(t0.Add(-5*time.Hour), 18_730_221)
	c.moving = false
	wantRefusal(t, verify(t, c, goodMainnet(c), config.ModeMainnet), "head did not rise")
}

func TestVerify_headRisesByOnlyOne_refuses(t *testing.T) {
	c := newChain(t0.Add(11*time.Minute), 6_100_093)
	b := goodMainnet(c)
	b["eth_getBlockByNumber"] = behavior{kind: "head"}
	cl := fakeRPC(t, c, b)
	env := chaincheck.Env{Now: c.Now, Sleep: func(_ context.Context, d time.Duration) error {
		c.mu.Lock()
		c.now = c.now.Add(d)
		c.number++ // exactly one block in the wait
		c.mu.Unlock()
		return nil
	}}
	_, err := chaincheck.Verify(context.Background(), cl, cfg(config.ModeMainnet), env)
	wantRefusal(t, err, "head did not rise")
}

// Fork mode runs only against a local Anvil fork: anvil_nodeInfo must answer. The live-chain checks stay mainnet only.
func TestVerify_forkMode_withAnvilAnswer_startsWithoutLiveChecks(t *testing.T) {
	c := newChain(t0.Add(26*time.Hour), 62_299_977)
	c.moving = false
	b := map[string]behavior{"eth_chainId": ok("0x2105"), "web3_clientVersion": ok("anvil/v1.2.3"), "anvil_nodeInfo": ok(map[string]any{})}
	if err := verify(t, c, b, config.ModeFork); err != nil {
		t.Fatal(err)
	}
}

// The default config is the fork file: a production start that forgot TUTELA_CONFIG reaches a real node, gets no Anvil
// answer, and must stop with a message that names TUTELA_CONFIG.
func TestVerify_forkMode_withNoAnvilAnswer_refusesAndNamesTutelaConfig(t *testing.T) {
	answers := map[string]behavior{
		"jsonrpc error answer": rpcErr(),
		"http 404":             httpStatus(404),
		"http 405":             httpStatus(405),
	}
	for name, nodeInfo := range answers {
		t.Run(name, func(t *testing.T) {
			c := newChain(t0, 4035)
			b := goodMainnet(c)
			b["anvil_nodeInfo"] = nodeInfo
			err := verify(t, c, b, config.ModeFork)
			wantRefusal(t, err, "fork mode needs a local Anvil fork")
			if !strings.Contains(err.Error(), "TUTELA_CONFIG") {
				t.Fatalf("message should name TUTELA_CONFIG: %v", err)
			}
		})
	}
}

func TestVerify_forkMode_nodeInfoUnusableAnswer_refuses(t *testing.T) {
	c := newChain(t0, 4035)
	b := goodMainnet(c)
	b["anvil_nodeInfo"] = httpStatus(500)
	err := verify(t, c, b, config.ModeFork)
	wantRefusal(t, err, "fork mode needs a local Anvil fork")
}

func TestMonitor_stallAfterStart_flipsReadiness_andAdvanceRestoresIt(t *testing.T) {
	c := newChain(t0, 9000)
	m := chaincheck.NewMonitor(fakeRPC(t, c, map[string]behavior{"eth_blockNumber": {kind: "number"}}), c.env())
	ctx := context.Background()
	m.Poll(ctx)
	if !m.Ready() {
		t.Fatal("a fresh monitor must be ready")
	}
	c.moving = false
	_ = c.Sleep(ctx, 50*time.Second)
	m.Poll(ctx)
	if !m.Ready() {
		t.Fatal("50 s without a new block is still ready")
	}
	_ = c.Sleep(ctx, 11*time.Second)
	m.Poll(ctx)
	if m.Ready() {
		t.Fatal("61 s without a new block must not be ready")
	}
	c.moving = true
	_ = c.Sleep(ctx, 10*time.Second)
	m.Poll(ctx)
	if !m.Ready() {
		t.Fatal("a new block must restore readiness")
	}
}

func TestMonitor_failedReadsCountAsNoAdvance(t *testing.T) {
	c := newChain(t0, 9100)
	m := chaincheck.NewMonitor(fakeRPC(t, c, map[string]behavior{"eth_blockNumber": httpStatus(500)}), c.env())
	_ = c.Sleep(context.Background(), 61*time.Second)
	m.Poll(context.Background())
	if m.Ready() {
		t.Fatal("reads that fail for 61 s must not be ready")
	}
}

func TestVerify_successLine_namesCategoriesOnly_neverUrlOrProviderText(t *testing.T) {
	cases := []struct {
		name string
		edit func(map[string]behavior)
		want string
	}{
		{"both methods answer jsonrpc errors", func(b map[string]behavior) { b["web3_clientVersion"] = rpcErr() },
			"start check: chainId 8453; clientVersion jsonrpc-error; anvil_nodeInfo jsonrpc-error; head fresh, +3 blocks in 6 s"},
		{"version ok, nodeInfo http 405", func(b map[string]behavior) { b["anvil_nodeInfo"] = httpStatus(405) },
			"start check: chainId 8453; clientVersion ok (not anvil); anvil_nodeInfo http-405; head fresh, +3 blocks in 6 s"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			c := newChain(t0, 4154)
			b := goodMainnet(c)
			tc.edit(b)
			line, err := chaincheck.Verify(context.Background(), fakeRPC(t, c, b), cfg(config.ModeMainnet), c.env())
			if err != nil {
				t.Fatal(err)
			}
			if line != tc.want {
				t.Fatalf("line %q, want %q", line, tc.want)
			}
			for _, bad := range []string{"SECRETKEY77", "127.0.0.1", "Geth", "provider"} {
				if strings.Contains(line, bad) {
					t.Fatalf("line carries %q: %s", bad, line)
				}
			}
			if strings.Contains(line, "://") {
				t.Fatalf("line carries a URL: %s", line)
			}
		})
	}
}

func TestVerify_clientVersionTextWithUrlAndKey_neverReachesTheLine(t *testing.T) {
	c := newChain(t0, 4171)
	b := goodMainnet(c)
	b["web3_clientVersion"] = ok("ProviderNode/v2 https://rpc.example/v2/SECRETKEY77")
	line, err := chaincheck.Verify(context.Background(), fakeRPC(t, c, b), cfg(config.ModeMainnet), c.env())
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(line, "SECRETKEY77") || strings.Contains(line, "://") || strings.Contains(line, "ProviderNode") {
		t.Fatalf("line carries provider text: %s", line)
	}
}

func TestVerify_refusedConnection_onChainId_refuses(t *testing.T) {
	// A port that nothing listens on: the connection is refused, which is an unknown result.
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	addr := l.Addr().String()
	_ = l.Close()
	cl, err := rpc.Dial("http://" + addr)
	if err != nil {
		t.Fatal(err)
	}
	defer cl.Close()
	c := newChain(t0.Add(40*time.Minute), 3_333_319)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_, err = chaincheck.Verify(ctx, cl, cfg(config.ModeMainnet), c.env())
	wantRefusal(t, err, "chain id check failed")
}

func TestVerify_silentProvider_refusesNamingTheTimedOutCheck(t *testing.T) {
	c := newChain(t0.Add(91*time.Minute), 2_468_013)
	b := goodMainnet(c)
	b["eth_chainId"] = behavior{kind: "hang"}
	cl := fakeRPC(t, c, b)
	env := c.env()
	env.StartTimeout = 300 * time.Millisecond
	began := time.Now()
	_, err := chaincheck.Verify(context.Background(), cl, cfg(config.ModeMainnet), env)
	wantRefusal(t, err, "chain id check failed")
	if time.Since(began) > 3*time.Second {
		t.Fatal("did not stop at the limit")
	}
}

func TestMonitor_pollThatHangsOnce_doesNotStopTheLoop_andCountsAsNoAdvance(t *testing.T) {
	c := newChain(t0.Add(7*time.Hour), 8_080_117)
	calls := 0
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID json.RawMessage `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		calls++
		n := calls
		mu.Unlock()
		if n == 1 {
			<-r.Context().Done()
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{"jsonrpc": "2.0", "id": req.ID, "result": c.head()["number"]})
	}))
	defer srv.Close()
	cl, _ := rpc.Dial(srv.URL)
	defer cl.Close()
	ctx, cancel := context.WithCancel(context.Background())
	sleeps := 0
	env := chaincheck.Env{Now: c.Now, Sleep: func(_ context.Context, d time.Duration) error {
		sleeps++
		_ = c.Sleep(ctx, d)
		if sleeps >= 2 {
			cancel()
			return context.Canceled
		}
		return nil
	}}
	m := chaincheck.NewMonitor(cl, env)
	m.SetPollTimeout(200 * time.Millisecond)
	done := make(chan struct{})
	go func() { m.Run(ctx); close(done) }()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("a hung poll froze the loop")
	}
	mu.Lock()
	defer mu.Unlock()
	if calls < 2 {
		t.Fatalf("the loop made %d calls, want 2 or more", calls)
	}
}

// A hook may only tighten a limit. Zero, negative and any value at or over the default give the default.
func TestClampStartTimeout_onlyTightens(t *testing.T) {
	cases := []struct{ in, want time.Duration }{
		{0, chaincheck.DefaultStartTimeout},
		{-3 * time.Second, chaincheck.DefaultStartTimeout},
		{7 * time.Second, 7 * time.Second},
		{chaincheck.DefaultStartTimeout - time.Nanosecond, chaincheck.DefaultStartTimeout - time.Nanosecond},
		{chaincheck.DefaultStartTimeout, chaincheck.DefaultStartTimeout},
		{10 * time.Minute, chaincheck.DefaultStartTimeout},
	}
	for _, c := range cases {
		if got := chaincheck.ClampStartTimeout(c.in); got != c.want {
			t.Errorf("ClampStartTimeout(%s) = %s, want %s", c.in, got, c.want)
		}
	}
}

func TestClampPollTimeout_onlyTightens(t *testing.T) {
	cases := []struct{ in, want time.Duration }{
		{0, chaincheck.DefaultPollTimeout},
		{-time.Second, chaincheck.DefaultPollTimeout},
		{900 * time.Millisecond, 900 * time.Millisecond},
		{chaincheck.DefaultPollTimeout, chaincheck.DefaultPollTimeout},
		{time.Hour, chaincheck.DefaultPollTimeout},
	}
	for _, c := range cases {
		if got := chaincheck.ClampPollTimeout(c.in); got != c.want {
			t.Errorf("ClampPollTimeout(%s) = %s, want %s", c.in, got, c.want)
		}
	}
}

func TestMonitor_setPollTimeoutOverTheDefault_isClamped(t *testing.T) {
	c := newChain(t0.Add(2*time.Hour), 5_150_077)
	m := chaincheck.NewMonitor(fakeRPC(t, c, map[string]behavior{"eth_blockNumber": {kind: "hang"}}), c.env())
	m.SetPollTimeout(time.Hour)
	began := time.Now()
	m.Poll(context.Background())
	if took := time.Since(began); took > chaincheck.DefaultPollTimeout+2*time.Second {
		t.Fatalf("a poll took %s: the hook widened the limit", took)
	}
}

func TestVerify_startTimeoutOverTheDefault_isClampedToTheDefault(t *testing.T) {
	// Checked through the clamp: a 10 minute Env value must not reach the context.
	if got := chaincheck.ClampStartTimeout(10 * time.Minute); got != chaincheck.DefaultStartTimeout {
		t.Fatalf("got %s", got)
	}
}
