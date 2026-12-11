package nodeguard_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"tutela/backend/internal/nodeguard"
)

// idNode records the id of each call that reaches the node, then answers through inner.
type idNode struct {
	inner  http.RoundTripper
	record func(id string)
}

func (n *idNode) RoundTrip(req *http.Request) (*http.Response, error) {
	b, _ := io.ReadAll(req.Body)
	var r struct {
		ID json.RawMessage `json:"id"`
	}
	_ = json.Unmarshal(b, &r)
	n.record(string(r.ID))
	req.Body = io.NopCloser(bytes.NewReader(b))
	return n.inner.RoundTrip(req)
}

// arrivals records when each call reached a node, by host and by request id.
type arrivals struct {
	mu   sync.Mutex
	at   map[string][]time.Time
	ids  []string
	host *hostNode
}

func newArrivals() *arrivals {
	a := &arrivals{at: map[string][]time.Time{}}
	a.host = &hostNode{host: func(h string) (int, string) {
		a.mu.Lock()
		a.at[h] = append(a.at[h], time.Now())
		a.mu.Unlock()
		return 200, okBody
	}}
	return a
}

func (a *arrivals) all() []time.Time {
	a.mu.Lock()
	defer a.mu.Unlock()
	var out []time.Time
	for _, v := range a.at {
		out = append(out, v...)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Before(out[j]) })
	return out
}

func nodesAB() []*url.URL {
	a, _ := url.Parse("https://node-a.invalid")
	b, _ := url.Parse("https://node-b.invalid")
	return []*url.URL{a, b}
}

// 40 distinct reads at once on one node paced at 50 a second with a burst of 5: no 100 ms window holds more than burst + rate x window, and none is lost.
func TestPace_theRateIsNeverExceeded(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{MaxRPS: 50, Burst: 5, PaceWait: 10 * time.Second})
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if status, body := do(t, rt, call(i+1, userSel, "0x"+itoa(1000+i))); status != 200 {
				t.Errorf("read %d: %d %s", i, status, body)
			}
		}()
	}
	wg.Wait()
	times := node.all()
	if len(times) != 40 {
		t.Fatalf("%d calls reached the node, want 40", len(times))
	}
	for i := range times {
		inWindow := 0
		for j := i; j < len(times) && times[j].Sub(times[i]) < 100*time.Millisecond; j++ {
			inWindow++
		}
		if inWindow > 5+5+1 { // burst, plus 50/s x 0.1 s, plus one for timer rounding
			t.Fatalf("%d calls within 100 ms of one call: the pace of 50 a second is broken", inWindow)
		}
	}
	if span := times[len(times)-1].Sub(times[0]); span < 600*time.Millisecond {
		t.Fatalf("40 calls took %s: with 5 free and 50 a second the last must wait for about 0.7 s", span)
	}
}

// The pacer has a default of its own through MaxRPS; 0 means this package paces nothing (the server always sets it).
func TestPace_zeroMaxRPS_pacesNothing(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{})
	start := time.Now()
	for i := 0; i < 30; i++ {
		do(t, rt, call(i+1, userSel, "0x"+itoa(2000+i)))
	}
	if time.Since(start) > 500*time.Millisecond {
		t.Fatal("an unpaced guard waited")
	}
}

// A fresh read (the pre-send and 1.40 checks) jumps the queue of waiting reads.
func TestPace_freshReadsGoFirst(t *testing.T) {
	var mu sync.Mutex
	var order []string
	node := &hostNode{host: func(string) (int, string) { return 200, okBody }}
	rec := &idNode{inner: node, record: func(id string) { mu.Lock(); order = append(order, id); mu.Unlock() }}
	reg := nodeguard.NewRegistry(1, 10*time.Second)
	a := nodesAB()[0]
	rt := nodeguard.New(rec, nodeguard.Options{Nodes: []*url.URL{a}, NodeRPS: []float64{20}, Burst: 1, PaceWait: 10 * time.Second, Registry: reg})
	do(t, rt, call(1, userSel, "0x01")) // takes the only token
	var wg sync.WaitGroup
	queued := 0
	launch := func(id int, ctx context.Context) {
		wg.Add(1)
		queued++
		go func() { defer wg.Done(); doCtx(t, rt, ctx, call(id, userSel, "0x"+itoa(3000+id))) }()
		waitForQueue(t, reg, a, queued) // queued in this order: the queue state, not a sleep
	}
	for id := 10; id < 14; id++ {
		launch(id, context.Background())
	}
	launch(99, nodeguard.WithFresh(context.Background()))
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if len(order) != 6 || order[0] != "1" || order[1] != "99" {
		t.Fatalf("order of arrival %v: want the first read, then the fresh read, then the others in the order they came", order)
	}
	if strings.Join(order[2:], ",") != "10,11,12,13" {
		t.Fatalf("order of the others %v: want first come, first served", order[2:])
	}
}

// When the first node's bucket is empty, a new read goes to the second node's bucket before it waits.
func TestPace_anEmptyFirstBucket_overflowsToTheSecondNode(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{Nodes: nodesAB(), MaxRPS: 5, Burst: 3, PaceWait: 5 * time.Second})
	start := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			doCtx(t, rt, nodeguard.WithSession(context.Background()), call(i+1, userSel, "0x"+itoa(4000+i)))
		}()
	}
	wg.Wait()
	node.mu.Lock()
	a, b := len(node.at["node-a.invalid"]), len(node.at["node-b.invalid"])
	node.mu.Unlock()
	if a != 3 || b != 3 {
		t.Fatalf("node a got %d calls and node b %d: with a burst of 3 each, 6 reads at once split 3 and 3", a, b)
	}
	if time.Since(start) > 300*time.Millisecond {
		t.Fatalf("6 reads took %s: they must not wait while the second bucket has room", time.Since(start))
	}
}

// With one node only, nothing overflows; the reads wait their turn.
func TestPace_oneNode_readsWaitTheirTurn(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{MaxRPS: 20, Burst: 2, PaceWait: 5 * time.Second})
	start := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 6; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); do(t, rt, call(i+1, userSel, "0x"+itoa(5000+i))) }()
	}
	wg.Wait()
	if d := time.Since(start); d < 150*time.Millisecond {
		t.Fatalf("6 reads on one node at 20 a second with a burst of 2 took %s: they did not wait", d)
	}
}

// A wait past the limit gives a clear error at the limit. It never hangs, and it does not rest the node.
func TestPace_aWaitPastTheLimit_isAClearError_andNeverRestsTheNode(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{MaxRPS: 1, Burst: 1, PaceWait: 150 * time.Millisecond})
	if status, _ := do(t, rt, call(1, userSel, "0x01")); status != 200 {
		t.Fatal("the first read must pass")
	}
	start := time.Now()
	status, body := do(t, rt, call(2, userSel, "0x02"))
	if d := time.Since(start); d > time.Second {
		t.Fatalf("the read waited %s: it must stop at the limit", d)
	}
	if status != 0 || !strings.Contains(body, "request slot") {
		t.Fatalf("status %d body %q: want a clear error that names the request slot", status, body)
	}
	if strings.Contains(body, "invalid") || strings.Contains(body, "http") {
		t.Fatalf("the error shows an address: %q", body)
	}
	time.Sleep(1100 * time.Millisecond) // a token is back: the node was never rested
	if status, _ := do(t, rt, call(3, userSel, "0x03")); status != 200 {
		t.Fatalf("after a token came back the read failed with %d", status)
	}
}

// A batch counts as ONE request: eight reads through Multicall3 take one token.
func TestPace_aBatchIsOneRequest(t *testing.T) {
	node := echoNode()
	rt := nodeguard.New(node, nodeguard.Options{MaxRPS: 1, Burst: 1, PaceWait: 2 * time.Second,
		Batch: &nodeguard.BatchOptions{Window: 300 * time.Millisecond, Max: 10, OffFor: time.Minute,
			Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }}})
	var bodies []string
	for i := 0; i < 8; i++ {
		bodies = append(bodies, readCall(10+i, "0xaaaaaaaa", t1, "0"+itoa(i)))
	}
	for i, got := range concurrently(t, rt, bodies) {
		if strings.Contains(got, "slot") || !strings.Contains(got, `"id":`+itoa(10+i)) {
			t.Errorf("read %d: %s", i, got)
		}
	}
	if log := node.log(); len(log) != 1 || log[0] != "multicall:8" {
		t.Fatalf("upstream %v, want one multicall of 8", log)
	}
}

// A batch with no free slot waits for ONE slot, like a single call (up to PaceWait). When none comes in time, every read of the batch gets the clear error at that
// moment: the batch is not split into single calls, which would ask for N slots exactly when slots are short.
func TestPace_aBatchWithNoFreeSlot_waitsForOne_andNeverSplitsIntoSingleCalls(t *testing.T) {
	node := echoNode()
	rt := nodeguard.New(node, nodeguard.Options{MaxRPS: 2, Burst: 1, PaceWait: 300 * time.Millisecond,
		Batch: &nodeguard.BatchOptions{Window: 100 * time.Millisecond, Max: 20, OffFor: time.Minute,
			Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }}})
	if _, body := do(t, rt, readCall(1, "0xcccccccc", t1, "00")); !strings.Contains(body, `"result"`) { // not batchable: takes the only slot
		t.Fatalf("the first call failed: %s", body)
	}
	var bodies []string
	for i := 0; i < 10; i++ {
		bodies = append(bodies, readCall(10+i, "0xaaaaaaaa", t1, "0"+itoa(i)))
	}
	got := concurrently(t, rt, bodies)
	for i, g := range got {
		if !strings.Contains(g, "request slot") {
			t.Errorf("read %d: %s, want the clear no-slot error", i, g)
		}
	}
	time.Sleep(700 * time.Millisecond) // a split would let a single call through when the next slot comes (every 500 ms)
	if log := node.log(); len(log) != 1 {
		t.Fatalf("upstream %v: only the first call may have reached the node", log)
	}
}

// An empty bucket and a batch that gets its slot in time: the batch uses one slot.
func TestPace_anEmptyBucket_aBatchOf10_usesOneSlot(t *testing.T) {
	node := echoNode()
	rt := nodeguard.New(node, nodeguard.Options{MaxRPS: 20, Burst: 1, PaceWait: time.Second,
		Batch: &nodeguard.BatchOptions{Window: 300 * time.Millisecond, Max: 20, OffFor: time.Minute,
			Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }}})
	do(t, rt, readCall(1, "0xcccccccc", t1, "00"))
	var bodies []string
	for i := 0; i < 10; i++ {
		bodies = append(bodies, readCall(10+i, "0xaaaaaaaa", t1, "0"+itoa(i)))
	}
	for i, g := range concurrently(t, rt, bodies) {
		if !strings.Contains(g, `"result"`) {
			t.Errorf("read %d: %s", i, g)
		}
	}
	if log := node.log(); len(log) != 2 || log[1] != "multicall:10" {
		t.Fatalf("upstream %v, want the first call and one multicall of 10", log)
	}
}

func windowMax(times []time.Time, window time.Duration) int {
	best := 0
	for i := range times {
		in := 0
		for j := i; j < len(times) && times[j].Sub(times[i]) < window; j++ {
			in++
		}
		best = max(best, in)
	}
	return best
}

// Every client of one node address shares that node's ONE bucket: the guard and any other reader (the log index) together stay inside the rate.
func TestPace_aGuardAndAnotherClientOfTheSameAddress_shareOneBucket(t *testing.T) {
	node := newArrivals()
	reg := nodeguard.NewRegistry(2, 10*time.Second)
	a := nodesAB()[0]
	guard := nodeguard.New(node.host, nodeguard.Options{Nodes: []*url.URL{a}, NodeRPS: []float64{50}, Burst: 2, PaceWait: 10 * time.Second, Registry: reg})
	other := reg.Transport(node.host, a, 8) // the rate of 8 is only for an address the guard does not hold: here it must be ignored
	var wg sync.WaitGroup
	for i := 0; i < 15; i++ {
		wg.Add(2)
		go func() { defer wg.Done(); do(t, guard, call(i+1, userSel, "0x"+itoa(6000+i))) }()
		go func() {
			defer wg.Done()
			req, _ := http.NewRequest(http.MethodPost, a.String(), strings.NewReader(call(100+i, userSel, "0x"+itoa(7000+i))))
			resp, err := other.RoundTrip(req)
			if err != nil {
				t.Errorf("the other client: %v", err)
				return
			}
			resp.Body.Close()
		}()
	}
	wg.Wait()
	times := node.all()
	if len(times) != 30 {
		t.Fatalf("%d calls reached the node, want 30", len(times))
	}
	if m := windowMax(times, 100*time.Millisecond); m > 2+5+1 {
		t.Fatalf("%d calls within 100 ms from two clients of one address: they do not share the bucket (rate 50 a second, burst 2)", m)
	}
	if span := times[len(times)-1].Sub(times[0]); span < 450*time.Millisecond {
		t.Fatalf("30 calls took %s: two buckets would have been faster than one at 50 a second", span)
	}
}

// A client of an address no guard holds gets a bucket of its own at the rate it names.
func TestPace_anAddressOfItsOwn_getsItsOwnBucket(t *testing.T) {
	node := newArrivals()
	reg := nodeguard.NewRegistry(1, 10*time.Second)
	own, _ := url.Parse("https://logs.invalid")
	tr := reg.Transport(node.host, own, 20)
	start := time.Now()
	for i := 0; i < 6; i++ {
		req, _ := http.NewRequest(http.MethodPost, own.String(), strings.NewReader(call(i+1, userSel, "0x01")))
		resp, err := tr.RoundTrip(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
	}
	if d := time.Since(start); d < 200*time.Millisecond {
		t.Fatalf("6 calls at 20 a second with a burst of 1 took %s", d)
	}
}

// The rate is by place in the node list: node A at 10 a second, node B at 80.
func TestPace_theRateIsByPositionInTheList(t *testing.T) {
	node := newArrivals()
	rt := nodeguard.New(node.host, nodeguard.Options{Nodes: nodesAB(), NodeRPS: []float64{10, 80}, Burst: 1, PaceWait: 10 * time.Second})
	start := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 40; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			doCtx(t, rt, nodeguard.WithSession(context.Background()), call(i+1, userSel, "0x"+itoa(8000+i)))
		}()
	}
	wg.Wait()
	elapsed := time.Since(start).Seconds()
	node.mu.Lock()
	a, b := len(node.at["node-a.invalid"]), len(node.at["node-b.invalid"])
	node.mu.Unlock()
	if float64(a) > 1+10*elapsed+1 {
		t.Fatalf("node a (10 a second) got %d calls in %.2f s", a, elapsed)
	}
	if float64(b) > 1+80*elapsed+1 || b <= a {
		t.Fatalf("node b (80 a second) got %d calls in %.2f s, node a %d", b, elapsed, a)
	}
}

// The log index (a client of the registry) goes after the fresh pre-send reads and before the page reads in the shared bucket: under a full page load it is
// served at its next token, not behind every queued page read.
func TestPace_theLogIndexGoesAfterFreshReads_andBeforePageReads(t *testing.T) {
	var mu sync.Mutex
	var order []string
	host := &hostNode{host: func(string) (int, string) { return 200, okBody }}
	rec := &idNode{inner: host, record: func(id string) { mu.Lock(); order = append(order, id); mu.Unlock() }}
	reg := nodeguard.NewRegistry(1, 10*time.Second)
	a := nodesAB()[0]
	guard := nodeguard.New(rec, nodeguard.Options{Nodes: []*url.URL{a}, NodeRPS: []float64{20}, Burst: 1, PaceWait: 10 * time.Second, Registry: reg})
	feed := reg.Transport(rec, a, 20)
	do(t, guard, call(1, userSel, "0x01")) // takes the only token
	var wg sync.WaitGroup
	queued := 0
	page := func(id int, ctx context.Context) {
		wg.Add(1)
		queued++
		go func() { defer wg.Done(); doCtx(t, guard, ctx, call(id, userSel, "0x"+itoa(9000+id))) }()
		waitForQueue(t, reg, a, queued)
	}
	for id := 10; id < 14; id++ { // a full page load is queued
		page(id, context.Background())
	}
	wg.Add(1)
	queued++
	go func() {
		defer wg.Done()
		req, _ := http.NewRequest(http.MethodPost, a.String(), strings.NewReader(call(50, userSel, "0x50")))
		resp, err := feed.RoundTrip(req)
		if err != nil {
			t.Errorf("the log index: %v", err)
			return
		}
		resp.Body.Close()
	}()
	waitForQueue(t, reg, a, queued)
	page(99, nodeguard.WithFresh(context.Background())) // a pre-send read comes last and still goes first
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(order, ",") != "1,99,50,10,11,12,13" {
		t.Fatalf("order of arrival %v: want the first, the fresh read, the log index, then the page reads in order", order)
	}
}

// One node written in different ways is still one node: a trailing "/", an upper-case host and a default port written out all give the same bucket. A different
// query is another plan of the provider and keeps its own bucket.
func TestPace_oneNodeInDifferentSpellings_sharesOneBucket(t *testing.T) {
	for _, spelling := range []string{"https://node-a.invalid/", "https://NODE-A.invalid", "https://node-a.invalid:443", "HTTPS://Node-A.invalid:443/"} {
		t.Run(spelling, func(t *testing.T) {
			reg := nodeguard.NewRegistry(1, 100*time.Millisecond)
			base, _ := url.Parse("https://node-a.invalid")
			other, _ := url.Parse(spelling)
			host := &hostNode{host: func(string) (int, string) { return 200, okBody }}
			a := reg.Transport(host, base, 1)
			b := reg.Transport(host, other, 1)
			send := func(tr http.RoundTripper) error {
				req, _ := http.NewRequest(http.MethodPost, base.String(), strings.NewReader(call(1, userSel, "0x01")))
				resp, err := tr.RoundTrip(req)
				if err == nil {
					resp.Body.Close()
				}
				return err
			}
			if err := send(a); err != nil {
				t.Fatalf("the first call: %v", err)
			}
			if err := send(b); err == nil {
				t.Fatal("the second spelling got a token of its own: one node has two buckets")
			}
		})
	}
	t.Run("a path with a key and the same path with a slash", func(t *testing.T) {
		reg := nodeguard.NewRegistry(1, 50*time.Millisecond)
		p1, _ := url.Parse("https://node-a.invalid/v1/KEY")
		p2, _ := url.Parse("https://node-a.invalid/v1/KEY/")
		host := &hostNode{host: func(string) (int, string) { return 200, okBody }}
		tr1, tr2 := reg.Transport(host, p1, 1), reg.Transport(host, p2, 1)
		req, _ := http.NewRequest(http.MethodPost, p1.String(), strings.NewReader("{}"))
		if resp, err := tr1.RoundTrip(req); err != nil {
			t.Fatal(err)
		} else {
			resp.Body.Close()
		}
		if _, err := tr2.RoundTrip(req); err == nil {
			t.Fatal("a trailing slash made a second bucket")
		}
	})
	t.Run("another query or path is another bucket", func(t *testing.T) {
		reg := nodeguard.NewRegistry(1, 50*time.Millisecond)
		host := &hostNode{host: func(string) (int, string) { return 200, okBody }}
		for _, raw := range []string{"https://node-a.invalid/v1/KEY1", "https://node-a.invalid/v1/KEY2", "https://node-a.invalid/v1?plan=a", "https://node-a.invalid/v1?plan=b"} {
			u, _ := url.Parse(raw)
			req, _ := http.NewRequest(http.MethodPost, raw, strings.NewReader("{}"))
			resp, err := reg.Transport(host, u, 1).RoundTrip(req)
			if err != nil {
				t.Fatalf("%s must have a bucket of its own: %v", raw, err)
			}
			resp.Body.Close()
		}
	})
}

// A log backfill (the log index sends queries back to back) does not starve the page reads: when both groups wait, the tokens alternate.
func TestPace_aLogBackfill_doesNotStarvePageReads(t *testing.T) {
	node := newArrivals()
	reg := nodeguard.NewRegistry(2, 5*time.Second)
	a := nodesAB()[0]
	guard := nodeguard.New(node.host, nodeguard.Options{Nodes: []*url.URL{a}, NodeRPS: []float64{20}, Burst: 2, PaceWait: 3 * time.Second, Registry: reg})
	feed := reg.Transport(node.host, a, 20)
	stop := make(chan struct{})
	var backfill sync.WaitGroup
	for k := 0; k < 4; k++ { // the log index: queries back to back, several at once
		backfill.Add(1)
		go func() {
			defer backfill.Done()
			for {
				select {
				case <-stop:
					return
				default:
				}
				req, _ := http.NewRequest(http.MethodPost, a.String(), strings.NewReader(call(1, userSel, "0x01")))
				if resp, err := feed.RoundTrip(req); err == nil {
					resp.Body.Close()
				}
			}
		}()
	}
	waitForQueue(t, reg, a, 3) // the backfill is queued
	var wg sync.WaitGroup
	failed := make(chan string, 8)
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			if status, body := do(t, guard, call(i+1, userSel, "0x"+itoa(9500+i))); status != 200 {
				failed <- body
			}
		}()
	}
	wg.Wait()
	close(stop)
	backfill.Wait()
	close(failed)
	for body := range failed {
		t.Errorf("a page read failed during the backfill: %s", body)
	}
}

// A guard call made with WithFeed (the log index's reads through the main node) goes in the feed group, not with the page reads.
func TestPace_aFeedContext_goesBeforePageReads_onAGuardedNode(t *testing.T) {
	var mu sync.Mutex
	var order []string
	host := &hostNode{host: func(string) (int, string) { return 200, okBody }}
	rec := &idNode{inner: host, record: func(id string) { mu.Lock(); order = append(order, id); mu.Unlock() }}
	reg := nodeguard.NewRegistry(1, 10*time.Second)
	a := nodesAB()[0]
	guard := nodeguard.New(rec, nodeguard.Options{Nodes: []*url.URL{a}, NodeRPS: []float64{20}, Burst: 1, PaceWait: 10 * time.Second, Registry: reg})
	do(t, guard, call(1, userSel, "0x01")) // takes the only token
	var wg sync.WaitGroup
	queued := 0
	launch := func(id int, ctx context.Context) {
		wg.Add(1)
		queued++
		go func() { defer wg.Done(); doCtx(t, guard, ctx, call(id, userSel, "0x"+itoa(9700+id))) }()
		waitForQueue(t, reg, a, queued)
	}
	for id := 10; id < 13; id++ {
		launch(id, context.Background())
	}
	launch(50, nodeguard.WithFeed(context.Background()))
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(order, ",") != "1,50,10,11,12" {
		t.Fatalf("order of arrival %v: want the first, the feed call, then the page reads", order)
	}
}

// waitForQueue waits until n calls wait for a slot of the node (no sleeps against a clock: the queue state itself).
func waitForQueue(t *testing.T, reg *nodeguard.Registry, u *url.URL, n int) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for reg.Waiting(u) < n {
		if time.Now().After(deadline) {
			t.Fatalf("only %d calls wait for a slot, want %d", reg.Waiting(u), n)
		}
		time.Sleep(time.Millisecond)
	}
}
