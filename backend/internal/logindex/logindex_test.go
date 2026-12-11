package logindex_test

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/logindex"
)

const deploy = uint64(1000)

var borrowerA = common.HexToHash("0xa11ce")

// fakeNode is a chain in memory. It answers a log query from its logs by block number only (the index's own filter is
// not what these tests are about). Like a load-balanced node it answers a range above its own head with an empty list.
type fakeNode struct {
	mu        sync.Mutex
	head      uint64
	logs      []types.Log
	maxRange  uint64 // 0: no limit; above it the node refuses with a "range too large" message
	failFrom  uint64 // a query that reaches this block fails (0: never)
	logErr    error  // when set, every log query fails with it
	headErr   error
	queries   [][2]uint64
	blockCall int
}

func (n *fakeNode) BlockNumber(context.Context) (uint64, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.blockCall++
	return n.head, n.headErr
}

func (n *fakeNode) FilterLogs(_ context.Context, q ethereum.FilterQuery) ([]types.Log, error) {
	n.mu.Lock()
	defer n.mu.Unlock()
	from, to := q.FromBlock.Uint64(), q.ToBlock.Uint64()
	n.queries = append(n.queries, [2]uint64{from, to})
	if n.logErr != nil {
		return nil, n.logErr
	}
	if n.maxRange != 0 && to-from+1 > n.maxRange {
		return nil, rpcErr{-32701, "query exceeds max block range 5000"}
	}
	if n.failFrom != 0 && to >= n.failFrom {
		return nil, errors.New("upstream unavailable https://secret-node.example/v2/KEY123")
	}
	var out []types.Log
	for _, l := range n.logs {
		if l.BlockNumber >= from && l.BlockNumber <= to && l.BlockNumber <= n.head {
			out = append(out, l)
		}
	}
	return out, nil
}

// rpcErr is a JSON-RPC error answer: only such an answer can be a range refusal.
type rpcErr struct {
	code int
	msg  string
}

func (e rpcErr) Error() string  { return e.msg }
func (e rpcErr) ErrorCode() int { return e.code }

func (n *fakeNode) set(f func(*fakeNode)) {
	n.mu.Lock()
	defer n.mu.Unlock()
	f(n)
}

func (n *fakeNode) spans() [][2]uint64 {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([][2]uint64(nil), n.queries...)
}

func logAt(block uint64, index uint, tx byte) types.Log {
	return types.Log{BlockNumber: block, Index: index, TxHash: common.Hash{tx}, Topics: []common.Hash{{1}, borrowerA}}
}

func keyOf(l types.Log) (common.Hash, bool) { return l.Topics[1], true }

func newIndex(t *testing.T, nodes []logindex.Node, tune func(*logindex.Config)) *logindex.Index {
	t.Helper()
	cfg := logindex.Config{
		Nodes: nodes, From: deploy, Key: keyOf, Range: 10_000, Poll: time.Millisecond, MaxBackoff: 5 * time.Millisecond,
		StaleAfter: time.Minute, Now: time.Now,
	}
	if tune != nil {
		tune(&cfg)
	}
	return logindex.New(cfg)
}

// A chain a million blocks past the deploy block is read in bounded, contiguous ranges from the deploy block, and a log far
// from the start is found.
func TestSync_readsAMillionBlocksInBoundedContiguousRanges(t *testing.T) {
	node := &fakeNode{head: deploy + 1_000_000, logs: []types.Log{logAt(deploy+3, 0, 1), logAt(deploy+999_990, 2, 2)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	next := deploy
	for i, s := range node.spans() {
		if s[0] != next || s[1]-s[0]+1 > 10_000 {
			t.Fatalf("query %d is %d..%d, want a start at %d and at most 10000 blocks", i, s[0], s[1], next)
		}
		next = s[1] + 1
	}
	if next != node.head+1 {
		t.Fatalf("queries end at %d, want the head %d", next-1, node.head)
	}
	if got := idx.For(borrowerA); len(got) != 2 || got[0].TxHash != (common.Hash{1}) || got[1].TxHash != (common.Hash{2}) {
		t.Fatalf("logs %v, want both, oldest first", got)
	}
	if st := idx.Status(); !st.Complete || st.Next != node.head+1 {
		t.Fatalf("status %+v, want complete with the next block after the head", st)
	}
}

// A node that refuses ranges above its limit: the range shrinks, the fill goes on, no block is skipped.
func TestSync_shrinksTheRangeWhenTheNodeRefusesIt(t *testing.T) {
	node := &fakeNode{head: deploy + 30_000, maxRange: 5_000, logs: []types.Log{logAt(deploy+29_999, 0, 7)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !idx.Status().Complete || len(idx.For(borrowerA)) != 1 {
		t.Fatalf("status %+v logs %d, want complete with the log", idx.Status(), len(idx.For(borrowerA)))
	}
	var covered uint64
	for _, s := range node.spans() {
		if s[1]-s[0]+1 <= 5_000 {
			covered += s[1] - s[0] + 1
		}
	}
	if covered != 30_001 {
		t.Fatalf("accepted queries cover %d blocks, want 30001 with no gap", covered)
	}
}

// A failed range never moves the cursor past it. The page is not complete; the next sync resumes there and loses nothing.
// The error text never holds the node's own words (they can carry the address).
func TestSync_aFailedRangeKeepsTheCursor_andTheNextSyncResumes(t *testing.T) {
	node := &fakeNode{head: deploy + 30_000, failFrom: deploy + 20_000, logs: []types.Log{logAt(deploy+25_000, 0, 9), logAt(deploy+5, 0, 8)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	err := idx.Sync(context.Background())
	if err == nil {
		t.Fatal("a failed range must be an error")
	}
	if strings.Contains(err.Error(), "secret-node") || strings.Contains(err.Error(), "KEY123") {
		t.Fatalf("error holds the node's text: %v", err)
	}
	st := idx.Status()
	if st.Complete || st.Next != deploy+20_000 {
		t.Fatalf("status %+v, want incomplete with the next block at the failed range %d", st, deploy+20_000)
	}
	if got := idx.For(borrowerA); len(got) != 1 || got[0].BlockNumber != deploy+5 {
		t.Fatalf("a log found before the failure must show: %v", got)
	}
	node.set(func(n *fakeNode) { n.failFrom = 0 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := idx.For(borrowerA); len(got) != 2 || !idx.Status().Complete {
		t.Fatalf("after the node came back: %d logs, status %+v", len(got), idx.Status())
	}
}

// A node whose head lags: the index reads no block above that head (the node would answer empty), keeps a safety margin,
// and finds the log once the head moves past it.
func TestSync_clampsToTheAnsweringNodesHead_withAMargin(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+150, 0, 5)}}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.Margin = 10 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	for _, s := range node.spans() {
		if s[1] > deploy+90 {
			t.Fatalf("a query reaches %d; head is %d and the margin 10", s[1], deploy+100)
		}
	}
	if len(idx.For(borrowerA)) != 0 {
		t.Fatal("the log is above the head")
	}
	node.set(func(n *fakeNode) { n.head = deploy + 200 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(idx.For(borrowerA)) != 1 {
		t.Fatal("the log was skipped after the head moved past it")
	}
}

// The overlap is read again each sync: a log seen twice is kept once, and a log that a reorg removed is dropped.
func TestSync_overlapDedupes_andDropsAReorgedLog(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+98, 0, 1), logAt(deploy+99, 0, 2)}}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.Overlap = 20 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	node.set(func(n *fakeNode) { n.head = deploy + 110; n.logs = n.logs[:1] }) // the second log was reorged away
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	got := idx.For(borrowerA)
	if len(got) != 1 || got[0].TxHash != (common.Hash{1}) {
		t.Fatalf("logs %v, want only the first, once", got)
	}
	spans := node.spans()
	if last := spans[len(spans)-1]; last[0] > deploy+101-20 {
		t.Fatalf("the second sync starts at %d, want it to re-read the overlap", last[0])
	}
}

// A log the node marks removed is never stored.
func TestSync_ignoresRemovedLogs(t *testing.T) {
	l := logAt(deploy+5, 0, 3)
	l.Removed = true
	idx := newIndex(t, []logindex.Node{&fakeNode{head: deploy + 10, logs: []types.Log{l}}}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(idx.For(borrowerA)) != 0 {
		t.Fatal("a removed log was stored")
	}
}

// A fork that restarts has a head below the cursor. With no overlap (the fork setting) the index drops the logs of the
// chain that is gone and reads again; it says "not complete" meanwhile and never keeps a ghost.
func TestSync_aChainThatWentBackDropsItsGhostLogs(t *testing.T) {
	node := &fakeNode{head: deploy + 50, logs: []types.Log{logAt(deploy+40, 0, 1)}}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.DropOnRewind = true })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(idx.For(borrowerA)) != 1 {
		t.Fatal("setup: the log must be indexed")
	}
	node.set(func(n *fakeNode) { n.head = deploy + 10; n.logs = nil }) // restart: a shorter chain, the log is gone
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := idx.For(borrowerA); len(got) != 0 {
		t.Fatalf("a ghost log stayed: %v", got)
	}
	node.set(func(n *fakeNode) { n.head = deploy + 20; n.logs = []types.Log{logAt(deploy+15, 0, 6)} })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := idx.For(borrowerA); len(got) != 1 || got[0].TxHash != (common.Hash{6}) || !idx.Status().Complete {
		t.Fatalf("new chain: logs %v status %+v", got, idx.Status())
	}
}

// A head that stands still is a success: the index stays complete as long as the node answers.
func TestStatus_aStandingHeadStaysComplete_andOldSuccessIsStale(t *testing.T) {
	now := time.Unix(1_000_000, 0)
	node := &fakeNode{head: deploy + 5}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) {
		c.StaleAfter = 30 * time.Second
		c.Now = func() time.Time { return now }
	})
	if idx.Status().Complete {
		t.Fatal("an index that never read is not complete")
	}
	for i := 0; i < 3; i++ {
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
		now = now.Add(10 * time.Second)
	}
	if !idx.Status().Complete {
		t.Fatal("a standing head with fresh successes must stay complete")
	}
	now = now.Add(time.Minute)
	if st := idx.Status(); st.Complete || st.LastSuccess.IsZero() {
		t.Fatalf("status %+v, want stale: not complete, with a last success", st)
	}
}

// The first node is the log node; when it fails the next node answers, and its own head is the one that clamps.
func TestSync_fallsBackToTheNextNode(t *testing.T) {
	bad := &fakeNode{head: deploy + 100, headErr: errors.New("down")}
	good := &fakeNode{head: deploy + 40, logs: []types.Log{logAt(deploy+30, 0, 4), logAt(deploy+60, 0, 5)}}
	idx := newIndex(t, []logindex.Node{bad, good}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := idx.For(borrowerA); len(got) != 1 || got[0].BlockNumber != deploy+30 {
		t.Fatalf("logs %v, want the one below the fallback node's head", got)
	}
	if len(bad.spans()) != 0 {
		t.Fatal("the failed node was asked for logs")
	}
}

// Run fills in the background with its own context, serves readers at the same time (go test -race), and ends when the
// context ends.
func TestRun_fillsInTheBackground_andStopsOnCancel(t *testing.T) {
	node := &fakeNode{head: deploy + 50_000, logs: []types.Log{logAt(deploy+49_000, 0, 3)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	go func() { idx.Run(ctx); close(done) }()
	deadline := time.Now().Add(5 * time.Second)
	for !idx.Status().Complete {
		_ = idx.For(borrowerA)
		if time.Now().After(deadline) {
			t.Fatal("the index did not fill")
		}
		time.Sleep(time.Millisecond)
	}
	node.set(func(n *fakeNode) { n.head += 10; n.logs = append(n.logs, logAt(deploy+50_005, 0, 4)) })
	for len(idx.For(borrowerA)) != 2 {
		if time.Now().After(deadline) {
			t.Fatal("a new log did not show")
		}
		time.Sleep(time.Millisecond)
	}
	cancel()
	select {
	case <-done:
	case <-time.After(5 * time.Second):
		t.Fatal("Run did not end on cancel")
	}
}

// While the node fails, Run backs off: it does not query in a tight loop.
func TestRun_backsOffOnErrors(t *testing.T) {
	node := &fakeNode{head: deploy + 10, headErr: errors.New("down")}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.Poll = 20 * time.Millisecond; c.MaxBackoff = 200 * time.Millisecond })
	ctx, cancel := context.WithTimeout(context.Background(), 300*time.Millisecond)
	defer cancel()
	idx.Run(ctx)
	node.mu.Lock()
	calls := node.blockCall
	node.mu.Unlock()
	if calls > 8 {
		t.Fatalf("%d calls in 300 ms with every call failing: no backoff", calls)
	}
	if calls < 2 {
		t.Fatalf("%d calls: Run must retry", calls)
	}
}

func spansOver(n *fakeNode, width uint64) int {
	c := 0
	for _, s := range n.spans() {
		if s[1]-s[0]+1 > width {
			c++
		}
	}
	return c
}

// Three different refusals. A range past the head and a rate limit never shrink the range, and none moves the cursor or counts
// as "no events".
func TestSync_onlyARangeRefusalShrinksTheRange(t *testing.T) {
	for name, e := range map[string]error{
		"past head":  errors.New("block range extends beyond current head block"),
		"rate limit": errors.New("429 rate limit exceeded"),
		"other":      errors.New("boom"),
	} {
		t.Run(name, func(t *testing.T) {
			node := &fakeNode{head: deploy + 30_000, logErr: e}
			idx := newIndex(t, []logindex.Node{node}, nil)
			for k := 0; k < 3; k++ {
				if err := idx.Sync(context.Background()); err == nil {
					t.Fatal("a refused query must be an error, never an empty answer")
				}
			}
			if st := idx.Status(); st.Next != deploy || st.Complete {
				t.Fatalf("status %+v: the cursor moved or the index is complete", st)
			}
			if got := spansOver(node, 10_000); got != 0 || len(node.spans()) != 3 {
				t.Fatalf("spans %v, want three queries of the full range and no shrink", node.spans())
			}
		})
	}
}

// Each node has its own range: a main node that allows 10 blocks does not narrow the log node, and a shrunk range grows back.
func TestSync_theRangeIsPerNode_andRecovers(t *testing.T) {
	logNode := &fakeNode{head: deploy + 5_000, headErr: errors.New("down")}
	mainNode := &fakeNode{head: deploy + 5_000, maxRange: 10}
	idx := newIndex(t, []logindex.Node{logNode, mainNode}, func(c *logindex.Config) { c.MaxQueries = 100_000 })
	_ = idx.Sync(context.Background()) // the log node is down; the main node refuses wide ranges and ends at 10
	logNode.set(func(n *fakeNode) { n.headErr = nil; n.head += 100_000 })
	mainNode.set(func(n *fakeNode) { n.head += 100_000 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := logNode.spans(); len(got) == 0 || got[0][1]-got[0][0]+1 != 10_000 {
		t.Fatalf("log node spans %v, want the first at its own 10000 range", got)
	}
}

func TestSync_aShrunkRangeGrowsBackAfterGoodQueries(t *testing.T) {
	node := &fakeNode{head: deploy + 1_000_000, maxRange: 2_500}
	idx := newIndex(t, []logindex.Node{node}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	node.set(func(n *fakeNode) { n.maxRange = 0; n.queries = nil; n.head += 500_000 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if spansOver(node, 5_000) == 0 {
		t.Fatalf("the range did not grow back after good queries: %v", node.spans()[:3])
	}
}

// "Complete" is close to the MAIN node's head. A log node that reached its own (old) head does not make the index complete, and the
// index falls back to the main node. A log node that lags never drops logs.
func TestSync_aStaleLogNodeNeverMakesTheIndexComplete(t *testing.T) {
	stale := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+50, 0, 1)}}
	mainNode := &fakeNode{head: deploy + 5_000, maxRange: 10}
	idx := newIndex(t, []logindex.Node{stale, mainNode}, func(c *logindex.Config) { c.MaxLag = 20 })
	if err := idx.Sync(context.Background()); err == nil {
		t.Fatal("main head is far ahead and the main node refuses the catch-up: not complete, and an error")
	}
	if st := idx.Status(); st.Complete {
		t.Fatalf("status %+v: complete because a stale node reached its own head", st)
	}
	if got := idx.For(borrowerA); len(got) != 1 {
		t.Fatalf("what the stale node gave must stay: %v", got)
	}
	mainNode.set(func(n *fakeNode) { n.head = deploy + 110; n.maxRange = 0 })
	stale.set(func(n *fakeNode) { n.head = deploy + 105 })
	if err := idx.Sync(context.Background()); err != nil || !idx.Status().Complete {
		t.Fatalf("err %v status %+v, want complete once the log node is close to the main head", err, idx.Status())
	}
}

// A node that would need thousands of queries to catch up is refused, not tried.
func TestSync_aTinyRangeNodeIsNotAskedToCatchUpThousandsOfBlocks(t *testing.T) {
	node := &fakeNode{head: deploy + 38_000, maxRange: 10}
	idx := newIndex(t, []logindex.Node{node}, nil)
	if err := idx.Sync(context.Background()); err == nil {
		t.Fatal("want a refusal")
	}
	if n := len(node.spans()); n > 20 {
		t.Fatalf("%d queries sent: the node was hammered", n)
	}
}

// Two logs of one block number and index with different block hashes (a reorg) are two logs, and one log twice is one.
func TestSync_dedupeUsesTheBlockHash(t *testing.T) {
	a, b := logAt(deploy+5, 0, 1), logAt(deploy+5, 0, 2)
	a.BlockHash, b.BlockHash = common.Hash{0xaa}, common.Hash{0xbb}
	node := &fakeNode{head: deploy + 10, logs: []types.Log{a, b, a}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if got := idx.For(borrowerA); len(got) != 2 {
		t.Fatalf("%d logs, want 2 (two block hashes, one repeated)", len(got))
	}
}

// The start probe names the node by role, never an address, and never stops anything.
func TestProbe_namesTheNodeThatRefusesTheRange(t *testing.T) {
	var lines []string
	mainNode := &fakeNode{head: deploy + 50_000, maxRange: 10}
	idx := newIndex(t, []logindex.Node{mainNode}, func(c *logindex.Config) {
		c.Logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	})
	idx.Probe(context.Background())
	if len(lines) != 1 || !strings.Contains(lines[0], "main node cannot serve a range of 10000") {
		t.Fatalf("lines %q", lines)
	}
}

// On Base a node whose head is far behind is a lagging backend, not a chain that went back: nothing is deleted, and the index is
// not complete while the main head is behind the cursor.
func TestSync_aLaggingMainNodeNeverWipesTheHistory_onBase(t *testing.T) {
	node := &fakeNode{head: deploy + 5_000, logs: []types.Log{logAt(deploy+4_000, 0, 1)}}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.Overlap = 64; c.MaxLag = 25 })
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	node.set(func(n *fakeNode) { n.head = deploy + 100 }) // one lagging backend answers
	_ = idx.Sync(context.Background())
	if got := idx.For(borrowerA); len(got) != 1 {
		t.Fatalf("a lagging node deleted a shown receipt: %v", got)
	}
	node.set(func(n *fakeNode) { n.head = deploy + 5_010 })
	if err := idx.Sync(context.Background()); err != nil || len(idx.For(borrowerA)) != 1 || !idx.Status().Complete {
		t.Fatalf("after the node caught up: err %v logs %d status %+v", err, len(idx.For(borrowerA)), idx.Status())
	}
}

// A list of log nodes is tried in order; one that failed is skipped for its cool-down, and never blocks the next.
func TestSync_aFailedLogNodeIsSkippedDuringItsCooldown_andNeverBlocksTheNext(t *testing.T) {
	bad := &fakeNode{head: deploy + 100, headErr: errors.New("down")}
	second := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+10, 0, 1)}}
	mainNode := &fakeNode{head: deploy + 100}
	idx := newIndex(t, []logindex.Node{bad, second, mainNode}, func(c *logindex.Config) { c.Cooldown = time.Hour })
	for k := 0; k < 3; k++ {
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if len(idx.For(borrowerA)) != 1 {
		t.Fatal("the second log node's log is missing")
	}
	bad.mu.Lock()
	calls := bad.blockCall
	bad.mu.Unlock()
	if calls != 1 {
		t.Fatalf("the failed node was asked %d times, want 1 (then skipped for its cool-down)", calls)
	}
}

// 12 days of blocks (5.18 million) on a healthy node at the full range fill, over several budgeted passes, and a restart does too.
func TestSync_twelveDaysOfBlocksOnAHealthyNodeFill(t *testing.T) {
	node := &fakeNode{head: deploy + 12*432_000, logs: []types.Log{logAt(deploy+5_000_000, 0, 1)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	for pass := 0; !idx.Status().Complete; pass++ {
		if pass > 10 {
			t.Fatal("the fill never ended")
		}
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatalf("pass %d: %v", pass, err)
		}
		if pass == 0 && idx.Status().Complete {
			t.Fatal("one budgeted pass cannot be the whole fill")
		}
		if pass == 0 {
			if st := idx.Status(); st.Complete || st.Next == deploy {
				t.Fatalf("partly filled: status %+v, want progress and not complete", st)
			}
		}
	}
	if len(idx.For(borrowerA)) != 1 || spansOver(node, 10_000) != 0 {
		t.Fatal("the log is missing, or the range was cut")
	}
}

// A burst of timeouts never shrinks the range; a healthy node after it fills.
func TestSync_aTimeoutBurstKeepsTheRange_thenAHealthyNodeFills(t *testing.T) {
	node := &fakeNode{head: deploy + 30_000, logErr: &url.Error{Op: "Post", URL: "https://x.invalid", Err: errors.New("net/http: request canceled (Client.Timeout exceeded while awaiting headers)")}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	for k := 0; k < 6; k++ {
		if err := idx.Sync(context.Background()); err == nil {
			t.Fatal("a timeout must be an error")
		}
	}
	node.set(func(n *fakeNode) { n.logErr = nil })
	if err := idx.Sync(context.Background()); err != nil || !idx.Status().Complete {
		t.Fatalf("err %v status %+v", err, idx.Status())
	}
	if spansOver(node, 10_000) != 0 || node.spans()[len(node.spans())-4][1]-node.spans()[len(node.spans())-4][0]+1 != 10_000 {
		t.Fatalf("spans %v: the range changed after timeouts", node.spans())
	}
}

// "limit exceeded" answers are not range refusals, whether JSON-RPC or HTTP: the range stays.
func TestSync_aDailyOrRequestLimitIsNotARangeRefusal(t *testing.T) {
	for name, e := range map[string]error{
		"daily limit":   rpcErr{-32005, "daily request limit exceeded"},
		"limit":         rpcErr{-32000, "limit exceeded"},
		"http 500":      rpc.HTTPError{StatusCode: 500, Status: "500", Body: []byte("range exceeded")},
		"plain timeout": errors.New("context deadline exceeded: block range"),
	} {
		t.Run(name, func(t *testing.T) {
			node := &fakeNode{head: deploy + 30_000, logErr: e}
			idx := newIndex(t, []logindex.Node{node}, nil)
			for k := 0; k < 4; k++ {
				_ = idx.Sync(context.Background())
			}
			if spansOver(node, 10_000) != 0 {
				t.Fatalf("spans %v", node.spans())
			}
			for _, s := range node.spans() {
				if s[1]-s[0]+1 != 10_000 {
					t.Fatalf("the range changed: %v", node.spans())
				}
			}
		})
	}
}

// A hung node does not hold a pass: one request is bounded.
func TestSync_aHungNodeIsCutAtTheQueryTimeout(t *testing.T) {
	hung := &hungNode{}
	idx := newIndex(t, []logindex.Node{hung}, func(c *logindex.Config) { c.QueryTimeout = 30 * time.Millisecond })
	started := time.Now()
	if err := idx.Sync(context.Background()); err == nil {
		t.Fatal("want an error")
	}
	if time.Since(started) > 2*time.Second {
		t.Fatal("the pass was held by the hung node")
	}
}

type hungNode struct{}

func (hungNode) BlockNumber(ctx context.Context) (uint64, error) { <-ctx.Done(); return 0, ctx.Err() }
func (hungNode) FilterLogs(ctx context.Context, _ ethereum.FilterQuery) ([]types.Log, error) {
	<-ctx.Done()
	return nil, ctx.Err()
}

// A proven range refusal that leaves the range far too small skips the node, and the skip ends: the full range is tried again.
func TestSync_aTinyRangeSkipExpires_andTheFullRangeIsTriedAgain(t *testing.T) {
	now := time.Unix(2_000_000, 0)
	node := &fakeNode{head: deploy + 38_000, maxRange: 10}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) { c.TinyCooldown = 2 * time.Minute; c.Now = func() time.Time { return now } })
	if err := idx.Sync(context.Background()); err == nil {
		t.Fatal("want a skip")
	}
	n := len(node.spans())
	if err := idx.Sync(context.Background()); err == nil || len(node.spans()) != n {
		t.Fatalf("the skipped node was asked again inside the cool-down (%d queries, was %d)", len(node.spans()), n)
	}
	now = now.Add(3 * time.Minute)
	node.set(func(x *fakeNode) { x.maxRange = 0 })
	if err := idx.Sync(context.Background()); err != nil || !idx.Status().Complete {
		t.Fatalf("after the skip: err %v status %+v", err, idx.Status())
	}
	last := node.spans()[n]
	if last[1]-last[0]+1 != 10_000 {
		t.Fatalf("the first query after the skip is %v, want the full range", last)
	}
}

// slowNode advances a test clock by cost on every log query, and refuses ranges over maxRange.
type slowNode struct {
	fakeNode
	clock    *clock
	cost     time.Duration
	hangLogs bool
}

func (n *slowNode) FilterLogs(ctx context.Context, q ethereum.FilterQuery) ([]types.Log, error) {
	if n.hangLogs {
		<-ctx.Done()
		return nil, ctx.Err()
	}
	n.clock.now = n.clock.now.Add(n.cost)
	return n.fakeNode.FilterLogs(ctx, q)
}

// M6: a node with a true 5,000-block limit, restarted days after the deploy, fills. It is never called "tiny".
func TestSync_aNodeWithAFiveThousandBlockLimitFillsSixDaysOfBlocks(t *testing.T) {
	node := &fakeNode{head: deploy + 6*432_000, maxRange: 5_000}
	idx := newIndex(t, []logindex.Node{node}, nil)
	for pass := 0; !idx.Status().Complete; pass++ {
		if pass > 20 {
			t.Fatal("never filled")
		}
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatalf("pass %d: %v", pass, err)
		}
	}
}

// The code -32701 alone (no words) is a range refusal.
func TestSync_code32701AloneShrinksTheRange(t *testing.T) {
	node := &fakeNode{head: deploy + 30_000, logErr: rpcErr{-32701, "x"}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	_ = idx.Sync(context.Background())
	sp := node.spans()
	if len(sp) < 2 || sp[1][1]-sp[1][0]+1 != 5_000 {
		t.Fatalf("spans %v, want the second query at half the range", sp)
	}
}

// The main node (the last) is exempt from the cool-down: it is asked again at once.
func TestSync_theMainNodeIsExemptFromTheCooldown(t *testing.T) {
	mainNode := &fakeNode{head: deploy + 10, headErr: errors.New("down")}
	idx := newIndex(t, []logindex.Node{mainNode}, func(c *logindex.Config) { c.Cooldown = time.Hour })
	for k := 0; k < 3; k++ {
		_ = idx.Sync(context.Background())
	}
	mainNode.mu.Lock()
	defer mainNode.mu.Unlock()
	if mainNode.blockCall < 3 {
		t.Fatalf("main was asked %d times in 3 passes", mainNode.blockCall)
	}
}

// One hung log request (the head answers) is cut at the query timeout.
func TestSync_aHungLogQueryIsCutAtTheQueryTimeout(t *testing.T) {
	c := &clock{time.Unix(1_000_000, 0)}
	node := &slowNode{fakeNode: fakeNode{head: deploy + 100}, clock: c, hangLogs: true}
	idx := newIndex(t, []logindex.Node{node}, func(cfg *logindex.Config) { cfg.QueryTimeout = 30 * time.Millisecond })
	started := time.Now()
	if err := idx.Sync(context.Background()); err == nil {
		t.Fatal("want an error")
	}
	if time.Since(started) > 2*time.Second {
		t.Fatal("the hung log query held the pass")
	}
}

// The pass budget: a pass stops when its time is used, and goes on from the cursor next time.
func TestSync_thePassBudgetStopsAPass(t *testing.T) {
	c := &clock{time.Unix(1_000_000, 0)}
	node := &slowNode{fakeNode: fakeNode{head: deploy + 100_000}, clock: c, cost: 4 * time.Second}
	idx := newIndex(t, []logindex.Node{node}, func(cfg *logindex.Config) { cfg.Now = c.Now; cfg.PassBudget = 10 * time.Second; cfg.Range = 1_000 })
	_ = idx.Sync(context.Background())
	if n := len(node.spans()); n > 4 || n < 2 {
		t.Fatalf("%d queries in a 10 s budget at 4 s each", n)
	}
	if idx.Status().Next == deploy {
		t.Fatal("no progress")
	}
}

// M8: a slow first node that is cut by its budget, far behind and gaining nothing, counts as a failure: the next node is tried, with one log line.
func TestSync_aSlowNodeFarBehindFailsOverToTheNextNode_withOneLogLine(t *testing.T) {
	c := &clock{time.Unix(1_000_000, 0)}
	slow := &slowNode{fakeNode: fakeNode{head: deploy + 50_000}, clock: c, cost: 4 * time.Second}
	fast := &fakeNode{head: deploy + 50_000, logs: []types.Log{logAt(deploy+49_000, 0, 1)}}
	var lines []string
	idx := newIndex(t, []logindex.Node{slow, fast}, func(cfg *logindex.Config) {
		cfg.Now = c.Now
		cfg.PassBudget = 10 * time.Second
		cfg.Range = 1_000
		cfg.Cooldown = time.Hour
		cfg.Logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	})
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !idx.Status().Complete || len(idx.For(borrowerA)) != 1 {
		t.Fatalf("the fast node did not finish the fill: %+v", idx.Status())
	}
	if len(lines) != 1 || !strings.Contains(lines[0], "log") {
		t.Fatalf("log lines %q, want exactly one about the node that failed", lines)
	}
}

// L10: a node that keeps failing logs once, on the change, and once more when it works again.
func TestSync_aFailingNodeLogsOnChangeOnly(t *testing.T) {
	bad := &fakeNode{head: deploy + 100, headErr: errors.New("down")}
	mainNode := &fakeNode{head: deploy + 100}
	var lines []string
	idx := newIndex(t, []logindex.Node{bad, mainNode}, func(c *logindex.Config) {
		c.Cooldown = 0
		c.Logf = func(f string, a ...any) { lines = append(lines, fmt.Sprintf(f, a...)) }
	})
	for k := 0; k < 20; k++ {
		_ = idx.Sync(context.Background())
	}
	if len(lines) != 1 {
		t.Fatalf("%d lines for 20 passes of one failure: %q", len(lines), lines)
	}
	bad.set(func(n *fakeNode) { n.headErr = nil })
	_ = idx.Sync(context.Background())
	if len(lines) != 2 || !strings.Contains(lines[1], "works again") {
		t.Fatalf("lines %q, want a recovery line", lines)
	}
}

// Catch-up against a node that serves at most 10 blocks a query, on a chain of 5 blocks a second (Base: one block every 0.2 s). The index keeps up if one
// pass reads more than the chain made since the last one. With the guard's real settings (margin 10 s, lag 50 s, poll 2 s, overlap 64 blocks), the index
// stays complete for 10 minutes of chain time, and its capacity is far above 5 blocks a second.
func TestSync_aTenBlockNodeKeepsUpWithABaseSpeedChain(t *testing.T) {
	const blocksPerSecond = 5
	const margin, maxLag, overlap = 50, 250, 64 // 10 s, 50 s, 12.8 s of block time at 0.2 s a block
	node := &fakeNode{head: deploy + 100, maxRange: 10}
	idx := newIndex(t, []logindex.Node{node}, func(c *logindex.Config) {
		c.Range, c.Margin, c.MaxLag, c.Overlap = 10, margin, maxLag, overlap
	})
	ctx := context.Background()
	if err := idx.Sync(ctx); err != nil {
		t.Fatal(err)
	}
	const pollSeconds = 2
	worst := 0
	for pass := 0; pass < 300; pass++ { // 600 s of chain time
		node.set(func(n *fakeNode) { n.head += blocksPerSecond * pollSeconds; n.queries = nil })
		if err := idx.Sync(ctx); err != nil {
			t.Fatalf("pass %d: %v", pass, err)
		}
		if !idx.Status().Complete {
			t.Fatalf("pass %d: the index fell behind a chain of %d blocks a second", pass, blocksPerSecond)
		}
		worst = max(worst, len(node.spans()))
	}
	t.Logf("a steady pass makes at most %d queries of 10 blocks (%d blocks, %d new)", worst, worst*10, blocksPerSecond*pollSeconds)
	// Capacity: from far behind, one pass reads up to MaxQueries queries; at the pass budget this is the blocks a second the index can gain.
	node.set(func(n *fakeNode) { n.head += 100_000; n.queries = nil })
	before := len(node.spans())
	if err := idx.Sync(ctx); err != nil {
		t.Logf("catch-up pass: %v", err)
	}
	read := len(node.spans()) - before
	perSecond := float64(read*10) / float64(pollSeconds)
	t.Logf("a catch-up pass reads %d queries (%d blocks): %.0f blocks a second at one pass every %d s", read, read*10, perSecond, pollSeconds)
	if perSecond < 5*10 {
		t.Errorf("catch-up reaches %.0f blocks a second; it must be far above the chain's 5", perSecond)
	}
}
