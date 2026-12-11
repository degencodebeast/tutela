package nodeguard_test

import (
	"context"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tutela/backend/internal/nodeguard"
)

// headerNode answers each call by script: a status and a Retry-After header value (empty: none).
type headerNode struct {
	mu    sync.Mutex
	calls int
	step  func(n int) (status int, retryAfter string)
}

func (h *headerNode) RoundTrip(req *http.Request) (*http.Response, error) {
	b, _ := io.ReadAll(req.Body)
	h.mu.Lock()
	h.calls++
	n := h.calls
	h.mu.Unlock()
	status, ra := h.step(n)
	hdr := http.Header{}
	if ra != "" {
		hdr.Set("Retry-After", ra)
	}
	body := "slow down"
	if status == 200 {
		_, body, _ = okAnswer(n, string(b))
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: hdr, Request: req}, nil
}

func (h *headerNode) count() int { h.mu.Lock(); defer h.mu.Unlock(); return h.calls }

// A guard with the DEFAULT rest (no Backoff options): the top of the jitter range, so the windows are exact.
func defaultGuard(node http.RoundTripper, c *clock) http.RoundTripper {
	return nodeguard.New(node, nodeguard.Options{Now: c.now, Rand: func() float64 { return 1 }})
}

func asks(t *testing.T, rt http.RoundTripper, node *headerNode, c *clock, after time.Duration) bool {
	t.Helper()
	c.add(after)
	before := node.count()
	do(t, rt, call(500+before, userSel, "0xaa"))
	return node.count() > before
}

func TestRest_after429_is10s_doubling_to60s(t *testing.T) {
	node := &headerNode{step: func(int) (int, string) { return 429, "" }}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := defaultGuard(node, c)
	do(t, rt, call(1, userSel, "0xaa"))
	for i, window := range []time.Duration{10 * time.Second, 20 * time.Second, 40 * time.Second, 60 * time.Second, 60 * time.Second} {
		if asks(t, rt, node, c, window-time.Second) {
			t.Fatalf("429 number %d: the node was asked 1 s before its %s rest ended", i+1, window)
		}
		if !asks(t, rt, node, c, 2*time.Second) {
			t.Fatalf("429 number %d: the node was not asked after its %s rest", i+1, window)
		}
	}
}

func TestRest_resetsAfterAGoodAnswer(t *testing.T) {
	node := &headerNode{step: func(n int) (int, string) {
		if n == 1 || n == 2 || n == 4 {
			return 429, ""
		}
		return 200, ""
	}}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := defaultGuard(node, c)
	do(t, rt, call(1, userSel, "0xaa")) // 429: 10 s
	if !asks(t, rt, node, c, 10*time.Second+time.Millisecond) {
		t.Fatal("not asked after 10 s")
	} // 429 again: 20 s
	if asks(t, rt, node, c, 19*time.Second) {
		t.Fatal("the second rest is 20 s")
	}
	if !asks(t, rt, node, c, 2*time.Second) { // call 3: good, resets
		t.Fatal("not asked after 20 s")
	}
	if !asks(t, rt, node, c, 0) { // call 4: a 429 again, now the first of a new run: 10 s
		t.Fatal("a good node is asked at once")
	}
	if asks(t, rt, node, c, 9*time.Second) || !asks(t, rt, node, c, 2*time.Second) {
		t.Fatal("after a good answer the rest starts again at 10 s")
	}
}

func TestRest_honoursRetryAfter_secondsAndDate_cappedAt60s(t *testing.T) {
	now := time.Unix(1_800_000_000, 0).UTC()
	for _, c := range []struct {
		name, header string
		window       time.Duration
	}{
		{"seconds", "30", 30 * time.Second},
		{"small seconds", "3", 3 * time.Second},
		{"date", now.Add(25 * time.Second).Format(http.TimeFormat), 25 * time.Second},
		{"too long", "600", 60 * time.Second},
		{"date too far", now.Add(time.Hour).Format(http.TimeFormat), 60 * time.Second},
		{"garbage", "soon", 10 * time.Second},
		{"negative", "-5", 10 * time.Second},
		{"date in the past", now.Add(-time.Hour).Format(http.TimeFormat), 10 * time.Second},
	} {
		t.Run(c.name, func(t *testing.T) {
			node := &headerNode{step: func(n int) (int, string) {
				if n == 1 {
					return 429, c.header
				}
				return 200, ""
			}}
			clk := &clock{t: now}
			fallback := c.header == "soon" || c.header == "-5" || strings.Contains(c.name, "past")
			rand := 0.0 // jitter at the bottom must not shorten Retry-After
			if fallback {
				rand = 1 // the default rest is jittered: its top is exact
			}
			rt := nodeguard.New(node, nodeguard.Options{Now: clk.now, Rand: func() float64 { return rand }})
			do(t, rt, call(1, userSel, "0xaa"))
			if c.window > time.Second && asks(t, rt, node, clk, c.window-time.Second) {
				t.Fatalf("asked 1 s before the %s rest ended", c.window)
			}
			if !asks(t, rt, node, clk, 2*time.Second) {
				t.Fatalf("not asked after the %s rest", c.window)
			}
		})
	}
}

// With two nodes, a 429 rests the node for its 429 window (10 s, doubling), not for the minute of an error: both nodes limited for a short burst must be asked
// again soon after it. A 5xx keeps the 60 s.
func TestRest_a429WithTwoNodes_restsForItsOwnWindow_notTheMinute(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var limited = map[string]bool{"node-a.invalid": true, "node-b.invalid": true}
	var mu sync.Mutex
	rt, _ := twoNodes(t, func(h string, n int) (int, string) {
		mu.Lock()
		defer mu.Unlock()
		if limited[h] {
			return 429, "slow down"
		}
		return 200, okBody
	}, clk)
	if status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01")); status == 200 {
		t.Fatal("both nodes are limited: the read must fail")
	}
	mu.Lock()
	limited["node-a.invalid"], limited["node-b.invalid"] = false, false
	mu.Unlock()
	clk.add(9 * time.Second) // twoNodes has a base of 1 s and a top of 8 s: after 9 s both windows are over
	if status, body := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2, userSel, "0x02")); status != 200 {
		t.Fatalf("9 s after a 429 on both nodes the read still fails: %d %s", status, body)
	}
}

func TestRest_a503WithTwoNodes_stillRestsForTheMinute(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
		if h == "node-a.invalid" && n <= 2 {
			return 503, "down"
		}
		return 200, okBody
	}, clk)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01"))
	clk.add(30 * time.Second)
	*hosts = (*hosts)[:0]
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2, userSel, "0x02"))
	if len(*hosts) == 0 || (*hosts)[0] != "node-b.invalid" {
		t.Fatalf("30 s after a 503 the first node must still rest: %v", *hosts)
	}
}

// The reviewer's case: one 429 on A, 15 s later the next read goes to A again (the default window is 10 s, not the minute of an error).
func TestRest_oneA429_15sLater_theReadGoesToAAgain(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var aLimited atomic.Bool
	aLimited.Store(true)
	var mu sync.Mutex
	var hosts []string
	node := &hostNode{host: func(h string) (int, string) {
		mu.Lock()
		hosts = append(hosts, h)
		mu.Unlock()
		if h == "node-a.invalid" && aLimited.Load() {
			return 429, "slow"
		}
		return 200, okBody
	}}
	rt := nodeguard.New(node, nodeguard.Options{Nodes: nodesAB(), Now: clk.now, Rand: func() float64 { return 1 }})
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01"))
	aLimited.Store(false)
	clk.add(15 * time.Second)
	mu.Lock()
	before := len(hosts)
	mu.Unlock()
	if status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2, userSel, "0x02")); status != 200 {
		t.Fatal("the read failed")
	}
	mu.Lock()
	defer mu.Unlock()
	if hosts[before] != "node-a.invalid" {
		t.Fatalf("15 s after one 429 on A the next read went to %s: %v", hosts[before], hosts)
	}
}

// A single read that gets a JSON-RPC limit answer (HTTP 200, error -32005) moves to the next node, and the first node rests for the 429 window only. A revert
// that happens to say "limit" is not a limit answer.
func TestRest_aJSONRPCLimitOnASingleRead_isA429(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var aLimited atomic.Bool
	aLimited.Store(true)
	var mu sync.Mutex
	var hosts []string
	node := &hostNode{host: func(h string) (int, string) {
		mu.Lock()
		hosts = append(hosts, h)
		mu.Unlock()
		if h == "node-a.invalid" && aLimited.Load() {
			return 200, `{"jsonrpc":"2.0","id":1,"error":{"code":-32005,"message":"daily request limit reached"}}`
		}
		return 200, okBody
	}}
	rt := nodeguard.New(node, nodeguard.Options{Nodes: nodesAB(), Now: clk.now, Rand: func() float64 { return 1 }})
	if status, body := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01")); status != 200 || !strings.Contains(body, `"result"`) {
		t.Fatalf("the read must be answered by the next node: %d %s", status, body)
	}
	aLimited.Store(false)
	clk.add(15 * time.Second)
	mu.Lock()
	before := len(hosts)
	mu.Unlock()
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2, userSel, "0x02"))
	mu.Lock()
	defer mu.Unlock()
	if hosts[before] != "node-a.invalid" {
		t.Fatalf("15 s after a JSON-RPC limit the next read went to %s: %v", hosts[before], hosts)
	}
}

func TestRest_aRevertThatSaysLimit_isNotALimitAnswer(t *testing.T) {
	var calls atomic.Int32
	node := &hostNode{host: func(h string) (int, string) {
		calls.Add(1)
		return 200, `{"jsonrpc":"2.0","id":1,"error":{"code":3,"message":"execution reverted: borrow limit","data":"0x"}}`
	}}
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := nodeguard.New(node, nodeguard.Options{Nodes: nodesAB(), Now: clk.now, Rand: func() float64 { return 1 }})
	_, body := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01"))
	if calls.Load() != 1 || !strings.Contains(body, "execution reverted") {
		t.Fatalf("a revert is the contract's answer: %d calls, %s", calls.Load(), body)
	}
}
