// Package nodeguard sits between the server's JSON-RPC client and its node. It exists because the node answers HTTP 429 when the
// server asks too often, and the page then shows a failed read. It does four things, for reads only:
//
//   - identical reads in flight at the same time share one node call (each caller gets its own request id back);
//   - a market read (a price, a pool) is kept for a short time (CacheTTL, 2 s) and shared; a read about one borrower is never kept, so the
//     1.40 check and every pre-send check read the node fresh;
//   - after an HTTP 429 the node is not asked again until a backed-off, jittered window ends (10 s, doubling at each 429 up to BackoffMax, 60 s,
//     and reset at the next good answer; a Retry-After of the node, seconds or a date, sets the window instead, capped at BackoffMax); the 429 itself is never retried at once;
//   - any other failure (a network error, a 5xx) gets one quick retry, only when the caller's deadline leaves room.
//
// Two marks on the request's context change what may be kept. WithFresh (the 1.40 check, a pre-send read): nothing is read from or put in the
// kept answers, so the node is asked. WithPreview (the setup estimate, the weekend line, which feed no transaction): every read may be kept for
// CacheTTL, also one about the borrower, but only for other previews. Without a mark only market reads are kept.
//
// A write (eth_sendRawTransaction and any method not listed as a read) passes through untouched.
package nodeguard

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"
)

// Options configure a guard. A zero value of each field is replaced by a default, except IsMarketRead (nil: nothing is kept).
type Options struct {
	// CacheTTL is how long a market read is kept. 0 keeps nothing.
	CacheTTL time.Duration
	// IsMarketRead says whether an eth_call (to, input as hex text) is a market read that may be shared for CacheTTL.
	IsMarketRead func(to, input string) bool
	Now          func() time.Time
	// Sleep waits for d, or ends early with the context's error.
	Sleep func(ctx context.Context, d time.Duration) error
	// Rand returns a number in [0, 1]: the jitter.
	Rand        func() float64
	BackoffBase time.Duration
	BackoffMax  time.Duration
	// Nodes is the ordered list of nodes (the first is the one the client dials). Empty or one: the request is left as it is. A read picks the first node
	// that is not backing off after a 429 and keeps it for the whole read (see WithSession).
	Nodes []*url.URL
	// Batch turns on Multicall3 batching of plain read calls (see BatchOptions). nil: no batching.
	Batch *BatchOptions
	// Gate holds out the nodes that have not passed their own chain checks (see Gate). nil: every node may serve.
	Gate *Gate
	// RecoverAfter is how long a node that failed (an error, a 5xx) rests before the reads try it first again. Default 60 s. A 429 rests for its backoff window.
	RecoverAfter time.Duration
	// MaxRPS is the outgoing pace of each node in requests a second, a token bucket of Burst requests (default 5) with a queue in which a fresh read goes first.
	// A call waits for its slot up to PaceWait (default 3 s, inside its own deadline), then fails with ErrNoSlot. A batch is one request. A new read whose first
	// node has no slot goes to the next node that has one before it waits. 0: no pacing (the server always sets a value).
	MaxRPS float64
	// NodeRPS is the rate by place in Nodes (one value: for every node). It wins over MaxRPS.
	NodeRPS []float64
	// Registry holds the buckets, so that other clients of the same node addresses share them (see Registry). nil: the guard makes its own.
	Registry *Registry
	Burst    int
	PaceWait time.Duration
	// TryTimeout is the limit of one try of one node (the HTTP call): a node that does not answer in time is a failed node (it rests, the read moves to the next node)
	// and gets no quick retry. 0: none, only the client's own limit. It never counts a caller who leaves: that is not a node failure.
	TryTimeout time.Duration
	// RetryDelay is the pause before the one quick retry; MinRetryRoom is the time that must be left before the caller's deadline after it.
	RetryDelay   time.Duration
	MinRetryRoom time.Duration
}

type ctxKey int

const (
	freshKey ctxKey = iota
	previewKey
	sessionKey
	feedKey
)

// session is one read of the page (one HTTP request to the server): all its node calls go to the same node, so the answers of two nodes are never
// mixed inside one read (they may be at different blocks).
type session struct {
	mu   sync.Mutex
	node int
	set  bool
	ok   bool // the read has an answer from its node: it never moves to another one
}

// WithSession starts a read: the first node call picks a node and the rest of the read keeps it.
func WithSession(ctx context.Context) context.Context {
	return context.WithValue(ctx, sessionKey, &session{})
}

// WithFresh marks the reads made with ctx as feeding a decision to send: they always reach the node.
func WithFresh(ctx context.Context) context.Context { return context.WithValue(ctx, freshKey, true) }

// WithFeed marks the reads made with ctx as the log index's own (receipts must not go stale): in the pacer of a node they go after the fresh reads and before
// the page reads, also when the node is one of the guard's. Give it the log index's context, never a request's.
func WithFeed(ctx context.Context) context.Context { return context.WithValue(ctx, feedKey, true) }

// WithPreview marks the reads made with ctx as a preview that feeds no transaction: they may be shared for a moment with other previews.
func WithPreview(ctx context.Context) context.Context {
	return context.WithValue(ctx, previewKey, true)
}

type guard struct {
	next http.RoundTripper
	o    Options

	mu       sync.Mutex
	flights  map[string]*flight
	cache    map[string]cached
	state    []nodeState
	buckets  []*bucket // the pacer of each node; nil when MaxRPS is 0
	randSeed uint64

	queues        map[batchKey]*batchQueue
	batchOffUntil time.Time
}

// nodeState is the 429 backoff of one node.
type nodeState struct {
	until time.Time // no call to this node before this time
	hits  int       // consecutive 429s
}

type flight struct {
	done   chan struct{}
	status int
	body   []byte
	ids    []string
	err    error
}

type cached struct {
	at     time.Time
	status int
	body   []byte
	ids    []string
}

// New wraps next. It is safe for concurrent use.
func New(next http.RoundTripper, o Options) http.RoundTripper {
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Sleep == nil {
		o.Sleep = func(ctx context.Context, d time.Duration) error {
			t := time.NewTimer(d)
			defer t.Stop()
			select {
			case <-t.C:
				return nil
			case <-ctx.Done():
				return ctx.Err()
			}
		}
	}
	n := len(o.Nodes)
	if n < 1 {
		n = 1
	}
	g := &guard{next: next, o: o, flights: map[string]*flight{}, cache: map[string]cached{}, state: make([]nodeState, n), randSeed: uint64(time.Now().UnixNano())}
	if g.o.Rand == nil {
		g.o.Rand = g.rand
	}
	if g.o.BackoffBase <= 0 {
		g.o.BackoffBase = 10 * time.Second
	}
	if g.o.BackoffMax <= 0 {
		g.o.BackoffMax = 60 * time.Second
	}
	if g.o.MaxRPS > 0 || len(g.o.NodeRPS) > 0 {
		if g.o.Burst <= 0 {
			g.o.Burst = DefaultBurst
		}
		if g.o.PaceWait <= 0 {
			g.o.PaceWait = DefaultPaceWait
		}
		reg := g.o.Registry
		if reg == nil {
			reg = NewRegistry(g.o.Burst, g.o.PaceWait)
			reg.now, reg.sleep = g.o.Now, g.o.Sleep
		}
		for i := range n {
			rate := g.o.MaxRPS
			switch {
			case len(g.o.NodeRPS) == 1:
				rate = g.o.NodeRPS[0]
			case i < len(g.o.NodeRPS):
				rate = g.o.NodeRPS[i]
			}
			if rate <= 0 {
				rate = DefaultRPS
			}
			var u *url.URL
			if i < len(g.o.Nodes) {
				u = g.o.Nodes[i]
			}
			g.buckets = append(g.buckets, reg.bucketFor(u, rate))
		}
	}
	if g.o.Batch != nil {
		if g.o.Batch.Window <= 0 {
			g.o.Batch.Window = 2 * time.Millisecond
		}
		if g.o.Batch.Max <= 0 {
			g.o.Batch.Max = 60
		}
		if g.o.Batch.OffFor <= 0 {
			g.o.Batch.OffFor = 5 * time.Minute
		}
	}
	if g.o.RecoverAfter <= 0 {
		g.o.RecoverAfter = 60 * time.Second
	}
	if g.o.RetryDelay <= 0 {
		g.o.RetryDelay = 150 * time.Millisecond
	}
	if g.o.MinRetryRoom <= 0 {
		g.o.MinRetryRoom = 500 * time.Millisecond
	}
	return g
}

// rand is a small xorshift in [0, 1]: jitter needs no strong source.
func (g *guard) rand() float64 {
	g.mu.Lock()
	defer g.mu.Unlock()
	g.randSeed ^= g.randSeed << 13
	g.randSeed ^= g.randSeed >> 7
	g.randSeed ^= g.randSeed << 17
	return float64(g.randSeed%1_000_001) / 1_000_000
}

var readMethods = map[string]bool{
	"eth_call": true, "eth_blockNumber": true, "eth_chainId": true, "eth_getBalance": true, "eth_getBlockByNumber": true,
	"eth_getBlockByHash": true, "eth_getCode": true, "eth_getLogs": true, "eth_getStorageAt": true, "eth_getTransactionByHash": true,
	"eth_getTransactionReceipt": true, "eth_getTransactionCount": true, "eth_estimateGas": true, "eth_gasPrice": true,
	"eth_feeHistory": true, "eth_maxPriorityFeePerGas": true, "net_version": true,
}

type rpcRequest struct {
	ID     json.RawMessage   `json:"id"`
	Method string            `json:"method"`
	Params []json.RawMessage `json:"params"`
}

// parsed is one HTTP body: one request or a batch.
type parsed struct {
	items []rpcRequest
	batch bool
}

func parse(body []byte) (parsed, bool) {
	t := bytes.TrimSpace(body)
	if len(t) == 0 {
		return parsed{}, false
	}
	if t[0] == '[' {
		var items []rpcRequest
		if json.Unmarshal(t, &items) != nil || len(items) == 0 {
			return parsed{}, false
		}
		return parsed{items: items, batch: true}, true
	}
	var one rpcRequest
	if json.Unmarshal(t, &one) != nil || one.Method == "" {
		return parsed{}, false
	}
	return parsed{items: []rpcRequest{one}}, true
}

func (p parsed) readOnly() bool {
	for _, it := range p.items {
		if !readMethods[it.Method] {
			return false
		}
	}
	return true
}

// key names the question: the methods and parameters, never the ids.
func (p parsed) key() string {
	var b strings.Builder
	for _, it := range p.items {
		b.WriteString(it.Method)
		b.WriteByte('|')
		for _, pr := range it.Params {
			b.Write(pr)
			b.WriteByte(',')
		}
		b.WriteByte(';')
	}
	return b.String()
}

func (p parsed) ids() []string {
	out := make([]string, len(p.items))
	for i, it := range p.items {
		out[i] = string(it.ID)
	}
	return out
}

// market reports whether the whole request is one market read that may be kept for CacheTTL.
func (g *guard) market(p parsed) bool {
	if g.o.CacheTTL <= 0 || g.o.IsMarketRead == nil || p.batch || p.items[0].Method != "eth_call" || len(p.items[0].Params) < 2 {
		return false
	}
	var block string
	if json.Unmarshal(p.items[0].Params[1], &block) != nil || block != "latest" {
		return false
	}
	var c struct{ To, Input, Data string }
	if json.Unmarshal(p.items[0].Params[0], &c) != nil {
		return false
	}
	input := c.Input
	if input == "" {
		input = c.Data
	}
	return g.o.IsMarketRead(strings.ToLower(c.To), strings.ToLower(input))
}

func (g *guard) RoundTrip(req *http.Request) (*http.Response, error) {
	if req.Body == nil {
		return g.next.RoundTrip(req)
	}
	body, err := io.ReadAll(req.Body)
	_ = req.Body.Close()
	if err != nil {
		return nil, err
	}
	p, ok := parse(body)
	if !ok || !p.readOnly() {
		return g.next.RoundTrip(withBody(req, body))
	}
	ctx := req.Context()
	key, ids := p.key(), p.ids()
	fresh, _ := ctx.Value(freshKey).(bool)
	preview, _ := ctx.Value(previewKey).(bool)
	// What may be kept, and under which name: a preview's answers are only for previews.
	keepable, cacheKey := false, key
	switch {
	case fresh || g.o.CacheTTL <= 0:
	case preview:
		keepable, cacheKey = true, "p:"+key
	case g.market(p):
		keepable, cacheKey = true, "m:"+key
	}
	if fresh {
		key = "f:" + key // a fresh read shares only with an identical fresh read in flight
	}
	for {
		g.mu.Lock()
		if keepable {
			if c, hit := g.cache[cacheKey]; hit && g.o.Now().Sub(c.at) < g.o.CacheTTL {
				g.mu.Unlock()
				return response(req, c.status, retarget(c.body, c.ids, ids)), nil
			}
		}
		if f, running := g.flights[key]; running {
			g.mu.Unlock()
			select {
			case <-f.done:
			case <-ctx.Done():
				return nil, ctx.Err()
			}
			if f.err != nil && ctx.Err() == nil && isContextErr(f.err) {
				continue // the caller that went first gave up; this one asks for itself
			}
			if f.err != nil {
				return nil, f.err
			}
			return response(req, f.status, retarget(f.body, f.ids, ids)), nil
		}
		f := &flight{done: make(chan struct{}), ids: ids}
		g.flights[key] = f
		g.mu.Unlock()

		f.status, f.body, f.err = g.sendBatched(ctx, req, body, p)
		g.mu.Lock()
		delete(g.flights, key)
		if f.err == nil && f.status == http.StatusOK && keepable && !hasRPCError(f.body) {
			g.cache[cacheKey] = cached{at: g.o.Now(), status: f.status, body: f.body, ids: ids}
			g.prune()
		}
		g.mu.Unlock()
		close(f.done)
		if f.err != nil {
			return nil, f.err
		}
		return response(req, f.status, f.body), nil
	}
}

func isContextErr(err error) bool {
	return err == context.Canceled || err == context.DeadlineExceeded
}

// prune drops kept answers that are past their time. The caller holds the lock.
func (g *guard) prune() {
	for k, c := range g.cache {
		if g.o.Now().Sub(c.at) >= g.o.CacheTTL {
			delete(g.cache, k)
		}
	}
}

// send makes the node call: not at all inside a 429 window, and with one quick retry after a failure that is not a 429.
// send makes the call on the node of this read. With several nodes, a read that has no answer yet from its node moves, whole, to the next node after an
// error or a 429 (nothing is mixed: it has nothing from the first). A read that has an answer stays on its node.
func (g *guard) send(ctx context.Context, req *http.Request, body []byte) (int, []byte, error) {
	node, paid := g.pick(ctx, true)
	s, _ := ctx.Value(sessionKey).(*session)
	tried := map[int]bool{}
	for {
		status, out, err, asked := g.sendOnAsked(ctx, req, body, node, paid)
		paid = false
		if err != nil && ctx.Err() != nil {
			// The caller left (a cancel, or its deadline): that is no node's failure. No node rests and no other node is tried.
			return 0, nil, ctx.Err()
		}
		if err == nil && status < 500 && status != http.StatusTooManyRequests {
			if s != nil {
				s.mu.Lock()
				s.ok = true
				s.mu.Unlock()
			}
			return status, out, err
		}
		if len(g.state) == 1 || s == nil {
			return status, out, err
		}
		s.mu.Lock()
		answered := s.ok
		s.mu.Unlock()
		if answered {
			return status, out, err
		}
		// Only a REAL answer of the node starts or extends its rest (for a 429 too: with other nodes to use, the first entry comes back after RecoverAfter, a minute).
		// A read that was skipped because the node already rests never did: it would push the rest forward for ever and no node would be asked again.
		if asked {
			g.rest(node)
		}
		tried[node] = true
		next := g.nextNode(tried)
		if next < 0 {
			return status, out, err
		}
		s.mu.Lock()
		s.node = next
		s.mu.Unlock()
		node = next
	}
}

// rest keeps a node that failed (an error, a 5xx) out of the first choice for RecoverAfter. A node that is already resting keeps its time: after a 429 that is
// the 429 window (10 s, doubling, or the node's Retry-After), which must not grow to the minute of an error.
func (g *guard) rest(node int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if now := g.o.Now(); !now.Before(g.state[node].until) {
		g.state[node].until = now.Add(g.o.RecoverAfter)
	}
}

// nextNode is the first node in order that was not tried and is not resting; -1 when there is none.
func (g *guard) nextNode(tried map[int]bool) int {
	g.mu.Lock()
	defer g.mu.Unlock()
	now := g.o.Now()
	for i, st := range g.state {
		if !tried[i] && g.o.Gate.IsOpen(i) && !now.Before(st.until) {
			return i
		}
	}
	return -1
}

// sendOnAsked calls one node. asked is false when the node was not called at all (it rests, or no request slot came in time), so the answer is ours and says
// nothing about the node. paid says the call already holds its request slot (the choice of the node took it).
func (g *guard) sendOnAsked(ctx context.Context, req *http.Request, body []byte, node int, paid bool) (status int, out []byte, err error, asked bool) {
	if err := ctx.Err(); err != nil {
		return 0, nil, err, false
	}
	if !g.o.Gate.IsOpen(node) {
		return 0, nil, ErrNodeNotChecked, false
	}
	if g.waiting(node) {
		return http.StatusTooManyRequests, []byte("the node asked us to slow down; waiting before the next call"), nil, false
	}
	if !paid {
		if err := g.pace(ctx, node); err != nil {
			return 0, nil, err, false
		}
	}
	status, out, err = g.sendOnce(ctx, req, body, node)
	return status, out, err, true
}

func (g *guard) sendOnce(ctx context.Context, req *http.Request, body []byte, node int) (int, []byte, error) {
	status, out, retryAfter, err := g.once(req, body, node)
	if err == nil && status == http.StatusOK && isLimitAnswer(out) {
		status = http.StatusTooManyRequests // the node's own limit in a JSON-RPC answer is a 429
	}
	switch {
	case err == nil && status == http.StatusTooManyRequests:
		g.rateLimited(node, retryAfter)
		return status, out, nil
	case err == nil && status < 500:
		if status == http.StatusOK {
			g.good(node)
		}
		return status, out, nil
	}
	// A caller who left, or a node that did not answer within its try limit: no quick retry (the next try would wait as long again).
	if ctx.Err() != nil || (err != nil && errors.Is(err, context.DeadlineExceeded)) {
		return status, out, err
	}
	// A network error or a 5xx: one quick retry, when the deadline leaves room for it.
	if dl, has := ctx.Deadline(); has && time.Until(dl) < g.o.RetryDelay+g.o.MinRetryRoom {
		return status, out, err
	}
	if sleepErr := g.o.Sleep(ctx, jittered(g.o.RetryDelay, g.o.Rand())); sleepErr != nil {
		return status, out, err
	}
	if g.pace(ctx, node) != nil { // no request slot for the retry: the first failure stands
		return status, out, err
	}
	status2, out2, retryAfter2, err2 := g.once(req, body, node)
	if err2 == nil && status2 == http.StatusTooManyRequests {
		g.rateLimited(node, retryAfter2)
	} else if err2 == nil && status2 == http.StatusOK {
		g.good(node)
	}
	return status2, out2, err2
}

// pick is the node of this read: the one it already has, else the first that is not backing off and has a request slot at once (else the first that is not
// backing off, else the one that is free soonest). With charge, the slot is taken and paid is true: the first call of the read does not pay again. A batched
// read does not charge: its batch pays one slot.
func (g *guard) pick(ctx context.Context, charge bool) (node int, paid bool) {
	if len(g.state) == 1 {
		return 0, false
	}
	s, _ := ctx.Value(sessionKey).(*session)
	if s != nil {
		s.mu.Lock()
		defer s.mu.Unlock()
		if s.set {
			return s.node, false
		}
	}
	g.mu.Lock()
	chosen, firstFree, soonest := -1, -1, -1
	now := g.o.Now()
	for i, st := range g.state {
		if !g.o.Gate.IsOpen(i) {
			continue // it has not passed its chain check
		}
		if !now.Before(st.until) {
			if firstFree < 0 {
				firstFree = i
			}
			if g.buckets == nil || chosen >= 0 {
				if chosen < 0 {
					chosen = i
				}
				continue
			}
			ok := false
			if charge {
				ok = g.buckets[i].tryTake(now)
			} else {
				ok = g.buckets[i].hasRoom(now)
			}
			if ok {
				chosen, paid = i, charge
			}
			continue
		}
		if soonest < 0 || st.until.Before(g.state[soonest].until) {
			soonest = i
		}
	}
	if chosen < 0 && firstFree >= 0 {
		// Every node that is not resting is paced out: join the queue that is shortest in time (the node of the first place when all are alike).
		chosen = firstFree
		if g.buckets != nil {
			best := g.buckets[firstFree].eta(now)
			for i, st := range g.state {
				if i != firstFree && g.o.Gate.IsOpen(i) && !now.Before(st.until) {
					if e := g.buckets[i].eta(now); e < best {
						chosen, best = i, e
					}
				}
			}
		}
	}
	g.mu.Unlock()
	if chosen < 0 {
		chosen = max(soonest, 0) // the open node that is free soonest; none open: the first, which fails with ErrNodeNotChecked
	}
	if s != nil {
		s.node, s.set = chosen, true
	}
	return chosen, paid
}

func (g *guard) once(req *http.Request, body []byte, node int) (int, []byte, time.Duration, error) {
	ctx := req.Context()
	if g.o.TryTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, g.o.TryTimeout)
		defer cancel()
	}
	sent := withBody(req.WithContext(ctx), body)
	if node < len(g.o.Nodes) {
		sent.URL = g.o.Nodes[node]
		sent.Host = g.o.Nodes[node].Host
	}
	resp, err := g.next.RoundTrip(sent)
	if err != nil {
		return 0, nil, 0, err
	}
	defer resp.Body.Close()
	out, err := io.ReadAll(resp.Body)
	if err != nil {
		return 0, nil, 0, err
	}
	return resp.StatusCode, out, parseRetryAfter(resp.Header.Get("Retry-After"), g.o.Now()), nil
}

// isLimitError says whether a JSON-RPC error is the node's request limit: the code -32005, or a message about a rate or a limit. A revert (code 3) is the
// contract's answer, whatever its text says.
// word429 finds 429 as a word of its own ("status 429"), never inside a longer number or hex string such as a block range or a trie node.
var word429 = regexp.MustCompile(`\b429\b`)

func isLimitError(code int, message string) bool {
	if code == -32005 {
		return true
	}
	if code == 3 {
		return false
	}
	m := strings.ToLower(message)
	return strings.Contains(m, "rate limit") || strings.Contains(m, "too many requests") || word429.MatchString(m) || strings.Contains(m, "request limit")
}

// isLimitAnswer says whether the body of one JSON-RPC answer is the node's request limit.
func isLimitAnswer(body []byte) bool {
	var r struct {
		Error *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	t := bytes.TrimSpace(body)
	if len(t) == 0 || t[0] != '{' || json.Unmarshal(t, &r) != nil || r.Error == nil {
		return false
	}
	return isLimitError(r.Error.Code, r.Error.Message)
}

// parseRetryAfter reads a Retry-After value, seconds or an HTTP date. A value that is not usable (empty, garbage, negative, a date in the past) gives 0.
func parseRetryAfter(v string, now time.Time) time.Duration {
	v = strings.TrimSpace(v)
	if v == "" {
		return 0
	}
	if secs, err := strconv.ParseInt(v, 10, 64); err == nil {
		if secs <= 0 {
			return 0
		}
		return time.Duration(min(secs, 1<<20)) * time.Second // the cap keeps the product in range
	}
	if at, err := http.ParseTime(v); err == nil {
		if d := at.Sub(now); d > 0 {
			return d
		}
	}
	return 0
}

func (g *guard) waiting(node int) bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.o.Now().Before(g.state[node].until)
}

// rateLimited rests a node after a 429: BackoffBase (10 s), doubling at each 429 up to BackoffMax (60 s), jittered. When the node sent a usable Retry-After, the
// rest is that long (never shorter, never jittered), capped at BackoffMax.
func (g *guard) rateLimited(node int, retryAfter time.Duration) {
	g.mu.Lock()
	g.state[node].hits++
	window := g.o.BackoffBase << min(g.state[node].hits-1, 20)
	if window > g.o.BackoffMax || window <= 0 {
		window = g.o.BackoffMax
	}
	g.mu.Unlock()
	j := jittered(window, g.o.Rand())
	if retryAfter > 0 {
		j = min(retryAfter, g.o.BackoffMax)
	}
	g.mu.Lock()
	g.state[node].until = g.o.Now().Add(j)
	g.mu.Unlock()
}

func (g *guard) good(node int) {
	g.mu.Lock()
	g.state[node].hits = 0
	g.mu.Unlock()
}

// jittered gives d scaled into [d/2, d] by r in [0, 1].
func jittered(d time.Duration, r float64) time.Duration {
	if r < 0 {
		r = 0
	}
	if r > 1 {
		r = 1
	}
	return time.Duration(float64(d) * (0.5 + 0.5*r))
}

func withBody(req *http.Request, body []byte) *http.Request {
	r := req.Clone(req.Context())
	r.Body = io.NopCloser(bytes.NewReader(body))
	r.ContentLength = int64(len(body))
	r.GetBody = func() (io.ReadCloser, error) { return io.NopCloser(bytes.NewReader(body)), nil }
	return r
}

func response(req *http.Request, status int, body []byte) *http.Response {
	return &http.Response{
		StatusCode: status, Status: http.StatusText(status), Proto: "HTTP/1.1", ProtoMajor: 1, ProtoMinor: 1,
		Header: http.Header{"Content-Type": []string{"application/json"}}, Body: io.NopCloser(bytes.NewReader(body)),
		ContentLength: int64(len(body)), Request: req,
	}
}

func hasRPCError(body []byte) bool {
	t := bytes.TrimSpace(body)
	if len(t) == 0 {
		return true
	}
	if t[0] == '[' {
		var items []struct {
			Error json.RawMessage `json:"error"`
		}
		if json.Unmarshal(t, &items) != nil {
			return true
		}
		for _, it := range items {
			if len(it.Error) > 0 && string(it.Error) != "null" {
				return true
			}
		}
		return false
	}
	var one struct {
		Error json.RawMessage `json:"error"`
	}
	if json.Unmarshal(t, &one) != nil {
		return true
	}
	return len(one.Error) > 0 && string(one.Error) != "null"
}

// retarget rewrites the ids of an answer made for the request ids `from` so that it answers `to` (the same questions, other ids).
func retarget(body []byte, from, to []string) []byte {
	same := len(from) == len(to)
	for i := 0; same && i < len(from); i++ {
		same = from[i] == to[i]
	}
	if same {
		return body
	}
	t := bytes.TrimSpace(body)
	if len(t) == 0 {
		return body
	}
	target := map[string]string{}
	for i := range from {
		if i < len(to) {
			target[from[i]] = to[i]
		}
	}
	if t[0] == '[' {
		var items []map[string]json.RawMessage
		if json.Unmarshal(t, &items) != nil {
			return body
		}
		for _, it := range items {
			if id, ok := it["id"]; ok {
				if nid, found := target[string(id)]; found {
					it["id"] = json.RawMessage(nid)
				}
			}
		}
		out, err := json.Marshal(items)
		if err != nil {
			return body
		}
		return out
	}
	var one map[string]json.RawMessage
	if json.Unmarshal(t, &one) != nil {
		return body
	}
	if id, ok := one["id"]; ok {
		if nid, found := target[string(id)]; found {
			one["id"] = json.RawMessage(nid)
		}
	}
	out, err := json.Marshal(one)
	if err != nil {
		return body
	}
	return out
}

// HasSession says whether ctx is inside a read started with WithSession.
func HasSession(ctx context.Context) bool {
	_, ok := ctx.Value(sessionKey).(*session)
	return ok
}
