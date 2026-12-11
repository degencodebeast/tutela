package nodeguard_test

import (
	"io"
	"net/http"
	"strings"
	"sync"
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
