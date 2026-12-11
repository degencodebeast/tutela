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
	rt := nodeguard.New(rec, nodeguard.Options{MaxRPS: 20, Burst: 1, PaceWait: 10 * time.Second})
	do(t, rt, call(1, userSel, "0x01")) // takes the only token
	var wg sync.WaitGroup
	launch := func(id int, ctx context.Context) {
		wg.Add(1)
		go func() { defer wg.Done(); doCtx(t, rt, ctx, call(id, userSel, "0x"+itoa(3000+id))) }()
		time.Sleep(5 * time.Millisecond) // queued in this order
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
	rt := nodeguard.New(node, nodeguard.Options{MaxRPS: 1, Burst: 1, PaceWait: 100 * time.Millisecond,
		Batch: &nodeguard.BatchOptions{Window: 20 * time.Millisecond, Max: 10, OffFor: time.Minute,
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
