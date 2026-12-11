package nodeguard_test

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"tutela/backend/internal/nodeguard"
)

// stubNode is the node: it counts what reaches it and answers from a script.
type stubNode struct {
	mu      sync.Mutex
	calls   int
	bodies  []string
	answer  func(n int, body string) (status int, resp string, err error)
	release chan struct{} // when set, an answer waits for it
}

func (s *stubNode) RoundTrip(req *http.Request) (*http.Response, error) {
	b, _ := io.ReadAll(req.Body)
	s.mu.Lock()
	s.calls++
	n := s.calls
	s.bodies = append(s.bodies, string(b))
	s.mu.Unlock()
	if s.release != nil {
		<-s.release
	}
	status, resp, err := s.answer(n, string(b))
	if err != nil {
		return nil, err
	}
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(resp)), Header: http.Header{}, Request: req}, nil
}

func (s *stubNode) count() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.calls
}

const priceSel = "0xaaaaaaaa" // a market read: a price
const userSel = "0xbbbbbbbb"  // a read about one borrower: never shared across time

func call(id int, sel, to string) string {
	return `{"jsonrpc":"2.0","id":` + itoa(id) + `,"method":"eth_call","params":[{"to":"` + to + `","input":"` + sel + `0000"},"latest"]}`
}

func itoa(i int) string { b, _ := json.Marshal(i); return string(b) }

func okAnswer(_ int, body string) (int, string, error) {
	var req struct {
		ID json.RawMessage `json:"id"`
	}
	_ = json.Unmarshal([]byte(body), &req)
	return 200, `{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":"0x01"}`, nil
}

type clock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *clock) now() time.Time { c.mu.Lock(); defer c.mu.Unlock(); return c.t }
func (c *clock) add(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

func newGuard(node http.RoundTripper, c *clock) http.RoundTripper {
	return nodeguard.New(node, nodeguard.Options{
		CacheTTL:     2 * time.Second,
		IsMarketRead: func(_, input string) bool { return strings.HasPrefix(input, priceSel) },
		Now:          c.now,
		Sleep:        func(ctx context.Context, d time.Duration) error { c.add(d); return ctx.Err() },
		Rand:         func() float64 { return 1 }, // the top of the jitter range: tests are exact
		BackoffBase:  time.Second,
		BackoffMax:   16 * time.Second,
		RetryDelay:   100 * time.Millisecond,
		MinRetryRoom: 300 * time.Millisecond,
	})
}

func do(t *testing.T, rt http.RoundTripper, body string) (int, string) {
	t.Helper()
	return doCtx(t, rt, context.Background(), body)
}

func doCtx(t *testing.T, rt http.RoundTripper, ctx context.Context, body string) (int, string) {
	t.Helper()
	req, _ := http.NewRequestWithContext(ctx, http.MethodPost, "http://node.invalid", bytes.NewReader([]byte(body)))
	resp, err := rt.RoundTrip(req)
	if err != nil {
		return 0, err.Error()
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func TestIdenticalReadsInFlight_shareOneNodeCall_eachWithItsOwnId(t *testing.T) {
	node := &stubNode{answer: okAnswer, release: make(chan struct{})}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(node, c)
	var wg sync.WaitGroup
	got := make([]string, 3)
	for i := range got {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, got[i] = do(t, rt, call(10+i, userSel, "0xaa"))
		}()
	}
	time.Sleep(50 * time.Millisecond) // all three are waiting on the one answer
	close(node.release)
	wg.Wait()
	if node.count() != 1 {
		t.Fatalf("%d node calls for 3 identical reads, want 1", node.count())
	}
	for i, g := range got {
		if !strings.Contains(g, `"id":`+itoa(10+i)) {
			t.Errorf("reader %d got %s: it must carry its own id", i, g)
		}
	}
}

func TestDifferentReadsInFlight_areNotShared(t *testing.T) {
	node := &stubNode{answer: okAnswer}
	rt := newGuard(node, &clock{t: time.Unix(1_800_000_000, 0)})
	do(t, rt, call(1, userSel, "0xaa"))
	do(t, rt, call(2, userSel, "0xbb"))
	if node.count() != 2 {
		t.Errorf("%d calls, want 2", node.count())
	}
}

func TestMarketRead_isCachedForTwoSeconds_andNothingElse(t *testing.T) {
	node := &stubNode{answer: okAnswer}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(node, c)
	do(t, rt, call(1, priceSel, "0xaa"))
	c.add(1900 * time.Millisecond)
	_, again := do(t, rt, call(2, priceSel, "0xaa"))
	if node.count() != 1 || !strings.Contains(again, `"id":2`) {
		t.Fatalf("a price read inside 2 s: %d calls, answer %s", node.count(), again)
	}
	c.add(200 * time.Millisecond)
	do(t, rt, call(3, priceSel, "0xaa"))
	if node.count() != 2 {
		t.Errorf("after 2 s the price is read again: %d calls", node.count())
	}
	// A read about one borrower (the 1.40 check, a pre-send check) is never cached.
	for i := 0; i < 3; i++ {
		do(t, rt, call(10+i, userSel, "0xaa"))
	}
	if node.count() != 5 {
		t.Errorf("3 sequential user reads must be 3 node calls: %d total", node.count())
	}
}

func TestAFailedAnswer_isNeverCached(t *testing.T) {
	node := &stubNode{answer: func(n int, body string) (int, string, error) {
		if n == 1 {
			return 200, `{"jsonrpc":"2.0","id":1,"error":{"code":-32000,"message":"boom"}}`, nil
		}
		return okAnswer(n, body)
	}}
	rt := newGuard(node, &clock{t: time.Unix(1_800_000_000, 0)})
	do(t, rt, call(1, priceSel, "0xaa"))
	_, second := do(t, rt, call(2, priceSel, "0xaa"))
	if node.count() != 2 || !strings.Contains(second, "result") {
		t.Errorf("%d calls, second %s", node.count(), second)
	}
}

func TestBackoffOn429_neverRetriesAtOnce_andShortCircuitsUntilTheWindowEnds(t *testing.T) {
	node := &stubNode{answer: func(n int, body string) (int, string, error) {
		if n <= 2 {
			return 429, `Too Many Requests`, nil
		}
		return okAnswer(n, body)
	}}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(node, c)
	status, _ := do(t, rt, call(1, userSel, "0xaa"))
	if status != 429 || node.count() != 1 {
		t.Fatalf("first: status %d, %d calls (the 429 must not be retried at once)", status, node.count())
	}
	// Inside the window (1 s at the top of the jitter range), the node is not asked at all.
	c.add(500 * time.Millisecond)
	status, _ = do(t, rt, call(2, userSel, "0xbb"))
	if status != 429 || node.count() != 1 {
		t.Fatalf("inside the window: status %d, %d calls, want 429 and no node call", status, node.count())
	}
	// After it, one request goes; the second 429 doubles the window.
	c.add(600 * time.Millisecond)
	status, _ = do(t, rt, call(3, userSel, "0xcc"))
	if status != 429 || node.count() != 2 {
		t.Fatalf("after the window: status %d, %d calls", status, node.count())
	}
	c.add(1500 * time.Millisecond) // 2 s window now: still inside
	if status, _ = do(t, rt, call(4, userSel, "0xdd")); status != 429 || node.count() != 2 {
		t.Fatalf("the window doubled: status %d, %d calls", status, node.count())
	}
	c.add(600 * time.Millisecond)
	if status, _ = do(t, rt, call(5, userSel, "0xee")); status != 200 || node.count() != 3 {
		t.Fatalf("after the doubled window: status %d, %d calls", status, node.count())
	}
	// A good answer resets the window: a new 429 starts again at the base.
}

func TestBackoff_hasJitter_andNeverExceedsItsMaximum(t *testing.T) {
	node := &stubNode{answer: func(int, string) (int, string, error) { return 429, "slow down", nil }}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rand := 0.0
	rt := nodeguard.New(node, nodeguard.Options{Now: c.now, Rand: func() float64 { return rand }, BackoffBase: time.Second, BackoffMax: 4 * time.Second,
		Sleep: func(ctx context.Context, d time.Duration) error { return nil }})
	do(t, rt, call(1, userSel, "0xaa")) // window with the bottom of the jitter range: half of 1 s
	c.add(499 * time.Millisecond)
	if _, _ = do(t, rt, call(2, userSel, "0xbb")); node.count() != 1 {
		t.Fatalf("inside the half-second window the node is not asked: %d", node.count())
	}
	c.add(2 * time.Millisecond)
	do(t, rt, call(3, userSel, "0xcc"))
	if node.count() != 2 {
		t.Fatalf("after half a second (bottom of the jitter) the node is asked again: %d", node.count())
	}
	for i := 0; i < 10; i++ { // many 429s: the window stops growing at the maximum
		c.add(5 * time.Second)
		do(t, rt, call(100+i, userSel, "0xdd"))
	}
	before := node.count()
	c.add(3900 * time.Millisecond)
	rand = 1
	do(t, rt, call(200, userSel, "0xee"))
	if node.count() != before+1 {
		t.Errorf("the window never grows past its 4 s maximum: %d then %d", before, node.count())
	}
}

func TestOtherFailures_getOneQuickRetry_forReadsOnly(t *testing.T) {
	flaky := &stubNode{answer: func(n int, body string) (int, string, error) {
		if n == 1 {
			return 0, "", errors.New("connection reset")
		}
		return okAnswer(n, body)
	}}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(flaky, c)
	ctx, cancel := context.WithDeadline(context.Background(), c.now().Add(time.Hour))
	defer cancel()
	if status, _ := doCtx(t, rt, ctx, call(1, userSel, "0xaa")); status != 200 || flaky.count() != 2 {
		t.Errorf("a read after a reset: status %d, %d calls, want one retry", status, flaky.count())
	}
	down := &stubNode{answer: func(int, string) (int, string, error) { return 503, "unavailable", nil }}
	rt = newGuard(down, c)
	if status, _ := doCtx(t, rt, ctx, call(1, userSel, "0xaa")); status != 503 || down.count() != 2 {
		t.Errorf("a 503 gets one retry and no more: status %d, %d calls", status, down.count())
	}
	send := &stubNode{answer: func(int, string) (int, string, error) { return 0, "", errors.New("reset") }}
	rt = newGuard(send, c)
	doCtx(t, rt, ctx, `{"jsonrpc":"2.0","id":1,"method":"eth_sendRawTransaction","params":["0x00"]}`)
	if send.count() != 1 {
		t.Errorf("a write is never retried: %d calls", send.count())
	}
}

func TestQuickRetry_isSkippedWhenTheDeadlineLeavesNoRoom(t *testing.T) {
	node := &stubNode{answer: func(int, string) (int, string, error) { return 0, "", errors.New("reset") }}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(node, c)
	ctx, cancel := context.WithDeadline(context.Background(), time.Now().Add(150*time.Millisecond))
	defer cancel()
	doCtx(t, rt, ctx, call(1, userSel, "0xaa"))
	if node.count() != 1 {
		t.Errorf("no room before the deadline: %d calls, want 1", node.count())
	}
}

func TestBatches_shareAndCountAsOne(t *testing.T) {
	var upstream int32
	node := &stubNode{answer: func(_ int, body string) (int, string, error) {
		atomic.AddInt32(&upstream, 1)
		var reqs []struct {
			ID json.RawMessage `json:"id"`
		}
		_ = json.Unmarshal([]byte(body), &reqs)
		return 200, `[{"jsonrpc":"2.0","id":` + string(reqs[0].ID) + `,"result":"0x01"},{"jsonrpc":"2.0","id":` + string(reqs[1].ID) + `,"result":"0x02"}]`, nil
	}, release: make(chan struct{})}
	rt := newGuard(node, &clock{t: time.Unix(1_800_000_000, 0)})
	batch := func(a, b int) string { return "[" + call(a, userSel, "0xaa") + "," + call(b, userSel, "0xbb") + "]" }
	var wg sync.WaitGroup
	out := make([]string, 2)
	for i, ids := range [][2]int{{1, 2}, {5, 6}} {
		wg.Add(1)
		go func() { defer wg.Done(); _, out[i] = do(t, rt, batch(ids[0], ids[1])) }()
	}
	time.Sleep(50 * time.Millisecond)
	close(node.release)
	wg.Wait()
	if atomic.LoadInt32(&upstream) != 1 {
		t.Fatalf("%d upstream calls for two identical batches", upstream)
	}
	for i, ids := range [][2]string{{`"id":1,`, `"id":2,`}, {`"id":5,`, `"id":6,`}} {
		if !strings.Contains(out[i], ids[0]) || !strings.Contains(out[i], ids[1]) {
			t.Errorf("batch %d must carry its own ids %v: %s", i, ids, out[i])
		}
	}
}

// A check that decides whether a transaction may go (the 1.40 check, a pre-send read) asks for a fresh read: even a price is read from the node.
func TestFreshContext_neverUsesTheKeptAnswer_evenForAMarketRead(t *testing.T) {
	node := &stubNode{answer: okAnswer}
	rt := newGuard(node, &clock{t: time.Unix(1_800_000_000, 0)})
	do(t, rt, call(1, priceSel, "0xaa"))
	do(t, rt, call(2, priceSel, "0xaa")) // kept: 1 node call so far
	if node.count() != 1 {
		t.Fatalf("setup: %d calls", node.count())
	}
	doCtx(t, rt, nodeguard.WithFresh(context.Background()), call(3, priceSel, "0xaa"))
	if node.count() != 2 {
		t.Errorf("a fresh read must reach the node: %d calls", node.count())
	}
	// And a fresh read leaves nothing behind for the next caller.
	doCtx(t, rt, nodeguard.WithFresh(context.Background()), call(4, priceSel, "0xbb"))
	do(t, rt, call(5, priceSel, "0xbb"))
	if node.count() != 4 {
		t.Errorf("a fresh read is not kept: %d calls, want 4", node.count())
	}
}

// A preview (the setup estimate, the weekend line) feeds no transaction: every read in it, also one about the borrower, may be shared for 2 s.
func TestPreviewContext_keepsEveryReadForTwoSeconds_butOnlyForPreviews(t *testing.T) {
	node := &stubNode{answer: okAnswer}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := newGuard(node, c)
	preview := nodeguard.WithPreview(context.Background())
	doCtx(t, rt, preview, call(1, userSel, "0xaa"))
	c.add(time.Second)
	_, again := doCtx(t, rt, preview, call(2, userSel, "0xaa"))
	if node.count() != 1 || !strings.Contains(again, `"id":2`) {
		t.Fatalf("a preview read inside 2 s: %d calls, answer %s", node.count(), again)
	}
	// What a preview kept is not given to a read that is not a preview.
	do(t, rt, call(3, userSel, "0xaa"))
	if node.count() != 2 {
		t.Errorf("a normal read must not be served from a preview's answer: %d calls", node.count())
	}
	c.add(1100 * time.Millisecond)
	doCtx(t, rt, preview, call(4, userSel, "0xaa"))
	if node.count() != 3 {
		t.Errorf("after 2 s the preview read goes to the node again: %d calls", node.count())
	}
	// Fresh wins over preview.
	doCtx(t, rt, nodeguard.WithFresh(preview), call(5, userSel, "0xaa"))
	if node.count() != 4 {
		t.Errorf("fresh wins: %d calls", node.count())
	}
}

// More than one node, an ordered list: always the first entry first; a read that gets an error or a 429 from its node BEFORE any answer starts again on the
// next node (nothing is mixed: it has no answer from the first); once a read has an answer from a node it stays there, also when that node then fails;
// the first entry is tried again after it had time to recover.
func twoNodes(t *testing.T, answer func(host string, n int) (int, string), c *clock) (http.RoundTripper, *[]string) {
	t.Helper()
	a, _ := url.Parse("https://node-a.invalid")
	b, _ := url.Parse("https://node-b.invalid")
	var mu sync.Mutex
	hosts := &[]string{}
	node := &hostNode{host: func(h string) (int, string) {
		mu.Lock()
		defer mu.Unlock()
		*hosts = append(*hosts, h)
		return answer(h, len(*hosts))
	}}
	rt := nodeguard.New(node, nodeguard.Options{Nodes: []*url.URL{a, b}, Now: c.now, Rand: func() float64 { return 1 }, BackoffBase: time.Second, BackoffMax: 8 * time.Second,
		RecoverAfter: 60 * time.Second, Sleep: func(ctx context.Context, d time.Duration) error { return nil }})
	return rt, hosts
}

const okBody = `{"jsonrpc":"2.0","id":1,"result":"0x01"}`

func TestNodes_aFirstCallThatFails_movesTheWholeReadToTheNextNode(t *testing.T) {
	for _, c := range []struct {
		name   string
		status int
	}{{"429", 429}, {"error 503", 503}} {
		t.Run(c.name, func(t *testing.T) {
			clk := &clock{t: time.Unix(1_800_000_000, 0)}
			rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
				if h == "node-a.invalid" {
					return c.status, "no"
				}
				return 200, okBody
			}, clk)
			one := nodeguard.WithSession(context.Background())
			for i := 1; i <= 3; i++ {
				if status, _ := doCtx(t, rt, one, call(i, userSel, "0x"+itoa(i))); status != 200 {
					t.Fatalf("call %d of the read: status %d", i, status)
				}
			}
			for _, h := range (*hosts)[len(*hosts)-3:] {
				if h != "node-b.invalid" {
					t.Fatalf("the read must stay on node B after the move: %v", *hosts)
				}
			}
			// The next read starts on B (A is resting), not on A.
			before := len(*hosts)
			doCtx(t, rt, nodeguard.WithSession(context.Background()), call(9, userSel, "0xf9"))
			if (*hosts)[before] != "node-b.invalid" {
				t.Errorf("the next read starts on B while A rests: %v", *hosts)
			}
			if c.status == 429 {
				// A 429 rests the node for its own window (1 s here, then doubling), not for the minute of an error.
				clk.add(2 * time.Second)
				before = len(*hosts)
				doCtx(t, rt, nodeguard.WithSession(context.Background()), call(10, userSel, "0xfa"))
				if (*hosts)[before] != "node-a.invalid" {
					t.Errorf("after the 429 window the first entry is tried first: %v", *hosts)
				}
				return
			}
			// A minute of rest for an error: at 59 s the first entry still rests.
			clk.add(59 * time.Second)
			before = len(*hosts)
			doCtx(t, rt, nodeguard.WithSession(context.Background()), call(11, userSel, "0xfb"))
			if (*hosts)[before] != "node-b.invalid" {
				t.Errorf("at 59 s the first entry still rests: %v", *hosts)
			}
			clk.add(2 * time.Second)
			before = len(*hosts)
			doCtx(t, rt, nodeguard.WithSession(context.Background()), call(10, userSel, "0xfa"))
			if (*hosts)[before] != "node-a.invalid" {
				t.Errorf("after the rest the first entry is tried first: %v", *hosts)
			}
		})
	}
}

// A node that times out, resets the connection or answers 5xx moves the read like a 429 does; a contract revert (a JSON-RPC error in a 200 answer) never does.
func TestNodes_aTimeoutOrAReset_moveTheReadToo_butARevertDoesNot(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	a, _ := url.Parse("https://node-a.invalid")
	b, _ := url.Parse("https://node-b.invalid")
	var hosts []string
	node := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		_, _ = io.ReadAll(req.Body)
		hosts = append(hosts, req.URL.Hostname())
		if req.URL.Hostname() == "node-a.invalid" {
			return nil, errors.New("context deadline exceeded (Client.Timeout exceeded while awaiting headers)")
		}
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(okBody)), Header: http.Header{}, Request: req}, nil
	})
	rt := nodeguard.New(node, nodeguard.Options{Nodes: []*url.URL{a, b}, Now: clk.now, Rand: func() float64 { return 1 }, RecoverAfter: 60 * time.Second,
		Sleep: func(ctx context.Context, d time.Duration) error { return nil }})
	if status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0xaa")); status != 200 {
		t.Fatalf("a timeout on node A: status %d, hosts %v", status, hosts)
	}
	// A revert is an answer: no move, no rest.
	hosts = nil
	revert := roundTripFunc(func(req *http.Request) (*http.Response, error) {
		_, _ = io.ReadAll(req.Body)
		hosts = append(hosts, req.URL.Hostname())
		return &http.Response{StatusCode: 200, Body: io.NopCloser(strings.NewReader(`{"jsonrpc":"2.0","id":1,"error":{"code":3,"message":"execution reverted"}}`)), Header: http.Header{}, Request: req}, nil
	})
	rt2 := nodeguard.New(revert, nodeguard.Options{Nodes: []*url.URL{a, b}, Now: clk.now, RecoverAfter: 60 * time.Second})
	doCtx(t, rt2, nodeguard.WithSession(context.Background()), call(1, userSel, "0xaa"))
	doCtx(t, rt2, nodeguard.WithSession(context.Background()), call(2, userSel, "0xbb"))
	for _, h := range hosts {
		if h != "node-a.invalid" {
			t.Errorf("a revert must not move the read or rest the node: %v", hosts)
		}
	}
}

type roundTripFunc func(*http.Request) (*http.Response, error)

func (f roundTripFunc) RoundTrip(r *http.Request) (*http.Response, error) { return f(r) }

func TestNodes_aReadThatHasAnAnswer_neverMovesToAnotherNode(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
		if h == "node-a.invalid" && n >= 2 {
			return 503, "gone"
		}
		return 200, okBody
	}, clk)
	one := nodeguard.WithSession(context.Background())
	if status, _ := doCtx(t, rt, one, call(1, userSel, "0xaa")); status != 200 {
		t.Fatalf("first call: %d", status)
	}
	if status, _ := doCtx(t, rt, one, call(2, userSel, "0xbb")); status != 503 {
		t.Fatalf("the second call fails on the node that answered the first, and is not moved: %d", status)
	}
	for _, h := range *hosts {
		if h != "node-a.invalid" {
			t.Errorf("a read with an answer from A never uses B: %v", *hosts)
		}
	}
}

func TestNodes_ifEveryNodeFails_theLastFailureIsReturned(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt, hosts := twoNodes(t, func(string, int) (int, string) { return 429, "slow" }, clk)
	status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0xaa"))
	if status != 429 || len(*hosts) != 2 {
		t.Errorf("status %d, hosts %v: each node asked once", status, *hosts)
	}
}

func TestNodes_withOneAddress_theRequestIsNotChanged(t *testing.T) {
	var seen string
	node := &hostNode{host: func(h string) (int, string) { seen = h; return 200, `{"jsonrpc":"2.0","id":1,"result":"0x01"}` }}
	rt := nodeguard.New(node, nodeguard.Options{})
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0xaa"))
	if seen != "node.invalid" {
		t.Errorf("host %q", seen)
	}
}

type hostNode struct {
	host func(host string) (int, string)
}

func (h *hostNode) RoundTrip(req *http.Request) (*http.Response, error) {
	_, _ = io.ReadAll(req.Body)
	status, resp := h.host(req.URL.Hostname())
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(resp)), Header: http.Header{}, Request: req}, nil
}

// Both nodes fail once (a short outage), then both are healthy. Reads keep coming every 30 s, as a page that polls.
// A node must be asked again within about a minute; a read that finds every node resting must not extend the rest of a node it never called.
func TestRev_allNodesRest_steadyReadsNeverLockThemOut(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var down atomic.Bool
	down.Store(true)
	rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
		if down.Load() {
			return 503, "down"
		}
		return 200, okBody
	}, clk)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01"))
	down.Store(false)
	ok := false
	for i := 0; i < 30; i++ { // 5 minutes of reads every 10 s
		clk.add(10 * time.Second)
		if status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2+i, userSel, "0x0"+itoa(i))); status == 200 {
			ok = true
			break
		}
	}
	if !ok {
		t.Fatalf("after a short outage of both nodes, 5 minutes of reads every 10 s never reached a node again: hosts %v", *hosts)
	}
}

// Reads through a burst of 429s on every node: nothing is asked while the nodes rest for their 429 window, a skipped read never extends a rest, and the first
// read after the window goes to the first node again.
func TestRest_aSkippedReadNeverExtendsIt_aBurstOf429s_recoversAfterTheWindow(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var limited atomic.Bool
	limited.Store(true)
	rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
		if limited.Load() {
			return 429, "slow"
		}
		return 200, okBody
	}, clk)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01")) // both nodes say 429: both rest for their window (1 s here)
	limited.Store(false)
	asked := len(*hosts)
	for i := 1; i <= 5; i++ { // reads inside the window: none reaches a node, and none extends the rest
		clk.add(100 * time.Millisecond)
		doCtx(t, rt, nodeguard.WithSession(context.Background()), call(10+i, userSel, "0x1"+itoa(i)))
	}
	if len(*hosts) != asked {
		t.Fatalf("inside the window no node is asked: %v", *hosts)
	}
	clk.add(time.Second) // past the window of 1 s since the 429s
	status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(20, userSel, "0x20"))
	if status != 200 || (*hosts)[asked] != "node-a.invalid" {
		t.Fatalf("after the window the first node is probed first: status %d, hosts %v", status, *hosts)
	}
}

// Both nodes resting: when the earlier rest ends, one read is let through to that node, and the other node is not asked.
func TestRest_bothResting_theNodeWhoseRestEndsFirstIsProbed(t *testing.T) {
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	var bDown atomic.Bool
	bDown.Store(true)
	rt, hosts := twoNodes(t, func(h string, n int) (int, string) {
		if h == "node-a.invalid" {
			return 503, "a down"
		}
		if bDown.Load() {
			return 503, "b down"
		}
		return 200, okBody
	}, clk)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(1, userSel, "0x01")) // A fails at t0, B fails at t0: both rest until t0+60 s
	clk.add(30 * time.Second)
	bDown.Store(false)
	before := len(*hosts)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(2, userSel, "0x02")) // both still resting: nobody is asked
	if len(*hosts) != before {
		t.Fatalf("both resting: nobody asked: %v", *hosts)
	}
	clk.add(31 * time.Second)
	status, _ := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(3, userSel, "0x03"))
	if status != 200 || len(*hosts) <= before {
		t.Fatalf("a probe goes through when the rest ends: status %d, hosts %v", status, *hosts)
	}
}
