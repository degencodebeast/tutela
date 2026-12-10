// Package logindex keeps the guard's Receipt logs and the spoke's LiquidationCall logs of every borrower in memory, so a loan
// page read makes no log query. One background loop reads blocks from the deploy block to the head in bounded ranges and
// then keeps up. The state is small: where the next unread block is (Next), whether the last pass reached the head
// (filled), and when a pass last worked (LastSuccess).
//
// The rules that keep it honest:
//   - A range is never wider than the node accepts. Each node has its own range: a refusal shrinks that node's range, and it grows
//     back after good queries. A range past the node's head, a rate limit and any other error never shrink it.
//   - Complete means close to the MAIN node's head (the last node), never just the head of a log node that may be stale.
//   - The upper end of a query is the head of the same node that answers it, less a margin. A load-balanced node can answer
//     a range above its own head with an empty list and no error; that must never move the cursor.
//   - Each pass reads an overlap of recent blocks again and replaces the stored logs of that window, so a log that a
//     reorg removed is dropped and a log read twice is kept once.
//   - A range that failed never moves the cursor. The loop backs off while it fails.
//   - No error from here holds text of the node (rpcerr.Safe), so no address reaches a log line.
package logindex

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/rpcerr"
)

// Node is the part of an RPC node the index reads. ethclient.Client has both methods.
type Node interface {
	BlockNumber(ctx context.Context) (uint64, error)
	FilterLogs(ctx context.Context, q ethereum.FilterQuery) ([]types.Log, error)
}

// Config sets one index. Nodes are tried in order for each pass: the log node first, the main node after it.
type Config struct {
	Nodes []Node
	// From is the first block to read (the guard's deploy block).
	From uint64
	// Addresses and Topic0 are the filter of every query: the guard and the spoke, and the two event ids.
	Addresses []common.Address
	Topic0    []common.Hash
	// Key says which borrower a log belongs to; a log it refuses is not stored.
	Key func(types.Log) (common.Hash, bool)
	// Range is the widest query, in blocks (above 0).
	Range uint64
	// Margin blocks below the head are not read yet (the newest blocks can still change).
	Margin uint64
	// Names label the nodes in log lines ("log", "main"); never an address. Default: "main" for the last node, "log" for the others.
	Names []string
	// Cooldown is how long a log node that failed is skipped (the main node, the last, is always tried). Zero: never skipped.
	Cooldown time.Duration
	// MaxLag is how many blocks behind the MAIN node's head (the last node) the cursor may be, beyond Margin, and the index still be
	// called complete. A log node that is stale never makes the index complete.
	MaxLag uint64
	// MaxQueries and PassBudget bound one pass: after this many log queries or this much time (defaults 200 and 10 s) the pass
	// stops and the next one goes on from the cursor. A long fill is many passes, never one that runs for minutes.
	MaxQueries int
	PassBudget time.Duration
	// QueryTimeout bounds one request to a node (default 10 s), so a hung node never holds a pass.
	QueryTimeout time.Duration
	// TinyQueries and TinyCooldown: a node whose range a PROVEN refusal made so small that the gap needs this many queries (default 500)
	// is skipped for TinyCooldown (default 2 min), then asked again at its full range.
	TinyQueries  uint64
	TinyCooldown time.Duration
	// RefusalWait is the short wait after a range refusal, before the halved range is tried.
	RefusalWait time.Duration
	// DropOnRewind (a fork only) drops the logs above a main head that fell back by more than Overlap: a restarted fork. On Base a
	// head that is behind is a lagging backend, so nothing is dropped.
	DropOnRewind bool
	// Overlap blocks before the cursor are read again each pass. A head that falls further back than this is a chain that
	// went back (a restarted fork): the logs above it are dropped.
	Overlap uint64
	// Poll is the wait between passes; the wait after a failure grows from it to MaxBackoff.
	Poll, MaxBackoff time.Duration
	// StaleAfter is how long after its last working pass the index stops calling itself complete.
	StaleAfter time.Duration
	Now        func() time.Time
	// Logf receives short status lines; it never gets a node's own text.
	Logf func(format string, args ...any)
}

// Status is what a reader may say about the history.
type Status struct {
	// Complete: every block from the start to the head (less the margin) was read, by a pass that worked recently.
	Complete    bool
	Next        uint64
	LastSuccess time.Time
}

// nodeState is one node and the range it takes now. The range is the node's own: a main node that allows 10 blocks never narrows
// the log node. It shrinks on a range refusal and grows back toward max after a run of good queries.
type nodeState struct {
	n        Node
	name     string
	cur, max uint64
	good     int
	// skipUntil is when a node that failed may be asked again.
	skipUntil time.Time
	// tiny: a proven range refusal left the range far too small; the node is skipped until skipUntil, then its range is restored.
	tiny bool
}

const goodQueriesToGrow = 10

func (ns *nodeState) shrink() { ns.cur = max(1, ns.cur/2); ns.good = 0 }

func (ns *nodeState) succeeded() {
	if ns.cur >= ns.max {
		return
	}
	if ns.good++; ns.good >= goodQueriesToGrow {
		ns.cur, ns.good = min(ns.max, ns.cur*2), 0
	}
}

// Index is safe for concurrent use.
type Index struct {
	cfg    Config
	syncMu sync.Mutex // one pass at a time

	nodes []*nodeState // the last one is the main node

	mu          sync.RWMutex
	logs        []types.Log // oldest first by block, then log index
	next        uint64
	filled      bool
	lastSuccess time.Time
}

// New makes an index that has read nothing.
func New(cfg Config) *Index {
	if cfg.Range == 0 {
		cfg.Range = 10_000
	}
	if cfg.Now == nil {
		cfg.Now = time.Now
	}
	if cfg.Poll <= 0 {
		cfg.Poll = 2 * time.Second
	}
	if cfg.MaxBackoff < cfg.Poll {
		cfg.MaxBackoff = 30 * time.Second
	}
	if cfg.Logf == nil {
		cfg.Logf = func(string, ...any) {}
	}
	if cfg.MaxQueries <= 0 {
		cfg.MaxQueries = 200
	}
	if cfg.PassBudget <= 0 {
		cfg.PassBudget = 10 * time.Second
	}
	if cfg.QueryTimeout <= 0 {
		cfg.QueryTimeout = 10 * time.Second
	}
	if cfg.TinyQueries == 0 {
		cfg.TinyQueries = 500
	}
	if cfg.TinyCooldown <= 0 {
		cfg.TinyCooldown = 2 * time.Minute
	}
	idx := &Index{cfg: cfg, next: cfg.From}
	for k, n := range cfg.Nodes {
		name := "log"
		if k == len(cfg.Nodes)-1 {
			name = "main"
		}
		if k < len(cfg.Names) {
			name = cfg.Names[k]
		}
		idx.nodes = append(idx.nodes, &nodeState{n: n, name: name, cur: cfg.Range, max: cfg.Range})
	}
	return idx
}

// Status is the state now.
func (i *Index) Status() Status {
	i.mu.RLock()
	defer i.mu.RUnlock()
	fresh := !i.lastSuccess.IsZero() && i.cfg.Now().Sub(i.lastSuccess) <= i.cfg.StaleAfter
	return Status{Complete: i.filled && fresh, Next: i.next, LastSuccess: i.lastSuccess}
}

// For lists the stored logs of one borrower, oldest first. The slice is the caller's own.
func (i *Index) For(key common.Hash) []types.Log {
	i.mu.RLock()
	defer i.mu.RUnlock()
	var out []types.Log
	for _, l := range i.logs {
		if k, ok := i.cfg.Key(l); ok && k == key {
			out = append(out, l)
		}
	}
	return out
}

// Run keeps the index current until ctx ends. Pass it a context of its own (the process's), never a request's.
func (i *Index) Run(ctx context.Context) {
	i.Probe(ctx)
	failures := 0
	for {
		wait := i.cfg.Poll
		if err := i.Sync(ctx); err != nil {
			if ctx.Err() != nil {
				return
			}
			failures++
			if failures == 1 || failures%30 == 0 {
				i.cfg.Logf("log index: pass failed (%d in a row): %v", failures, err)
			}
			for n := 1; n < failures && wait < i.cfg.MaxBackoff; n++ {
				wait *= 2
			}
			wait = min(wait, i.cfg.MaxBackoff)
		} else {
			failures = 0
		}
		select {
		case <-ctx.Done():
			return
		case <-time.After(wait):
		}
	}
}

// Probe sends one query at the configured range to each node and logs one line for a node that refuses it. It never stops the
// process: the range of a refusing node shrinks later, as it is learned.
func (i *Index) Probe(ctx context.Context) {
	i.syncMu.Lock()
	defer i.syncMu.Unlock()
	for _, ns := range i.nodes {
		head, err := ns.n.BlockNumber(ctx)
		if err != nil || head < i.cfg.From {
			continue
		}
		to := head
		from := max(i.cfg.From, to-min(to, ns.cur-1))
		_, err = ns.n.FilterLogs(ctx, query(i.cfg, from, to))
		switch kindOf(err) {
		case kindNone:
		case kindRange:
			i.cfg.Logf("log index: the %s node cannot serve a range of %d blocks", ns.name, ns.cur)
		default:
			i.cfg.Logf("log index: the %s node probe failed: %v", ns.name, failure(err))
		}
	}
}

// Sync runs one pass: it reads from the cursor to the head, trying each node in turn until one answers. It returns the
// last node's error when none does; whatever was read before the failure stays.
func (i *Index) Sync(ctx context.Context) error {
	i.syncMu.Lock()
	defer i.syncMu.Unlock()
	var err error
	for k, ns := range i.nodes {
		if ns.tiny {
			if i.cfg.Now().Before(ns.skipUntil) {
				err = fmt.Errorf("the %s node's range is too small for the gap: waiting", ns.name)
				continue
			}
			ns.tiny, ns.cur = false, ns.max
		}
		if k < len(i.nodes)-1 && i.cfg.Now().Before(ns.skipUntil) {
			continue
		}
		if err = i.syncOn(ctx, ns); err == nil {
			return nil
		}
		if ctx.Err() != nil {
			break
		}
		if !ns.tiny {
			ns.skipUntil = i.cfg.Now().Add(i.cfg.Cooldown)
		}
	}
	if err == nil {
		err = errors.New("no log node")
	}
	return err
}

func query(cfg Config, from, to uint64) ethereum.FilterQuery {
	return ethereum.FilterQuery{
		FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(to),
		Addresses: cfg.Addresses, Topics: [][]common.Hash{cfg.Topic0},
	}
}

func (i *Index) syncOn(ctx context.Context, ns *nodeState) error {
	isMain := ns == i.nodes[len(i.nodes)-1]
	mainHead, err := i.blockNumber(ctx, i.nodes[len(i.nodes)-1].n)
	if err != nil {
		return failure(err)
	}
	head := mainHead
	if !isMain {
		if head, err = i.blockNumber(ctx, ns.n); err != nil {
			return failure(err)
		}
	}
	// end is the first block that is NOT read: the answering node's head less the margin.
	end := exclusiveEnd(head, i.cfg.Margin)
	i.mu.Lock()
	// Only the MAIN node's head says the chain went back; a log node that lags or is stale never drops anything.
	if mainEnd := exclusiveEnd(mainHead, i.cfg.Margin); i.cfg.DropOnRewind && mainEnd < i.next && i.next-mainEnd > i.cfg.Overlap {
		i.filled = false
		i.dropFrom(mainEnd)
		i.next = max(mainEnd, i.cfg.From)
	}
	from := i.next - min(i.cfg.Overlap, i.next-i.cfg.From)
	i.mu.Unlock()

	started, queries := i.cfg.Now(), 0
	for from < end {
		if queries >= i.cfg.MaxQueries || i.cfg.Now().Sub(started) > i.cfg.PassBudget {
			break // the next pass goes on from the cursor
		}
		queries++
		to := min(from+ns.cur-1, end-1)
		qctx, cancel := context.WithTimeout(ctx, i.cfg.QueryTimeout)
		logs, err := ns.n.FilterLogs(qctx, query(i.cfg, from, to))
		cancel()
		if err != nil {
			// Only a proven range refusal shrinks the range, once per query and after a short wait. Every other failure backs off with
			// the range unchanged. None is "no events", and none moves the cursor.
			if kindOf(err) == kindRange && ns.cur > 1 {
				ns.shrink()
				if (end-from)/ns.cur >= i.cfg.TinyQueries {
					ns.tiny, ns.skipUntil = true, i.cfg.Now().Add(i.cfg.TinyCooldown)
					return fmt.Errorf("the %s node refused the range and would need over %d queries now: skipped for a while", ns.name, i.cfg.TinyQueries)
				}
				if i.cfg.RefusalWait > 0 {
					select {
					case <-ctx.Done():
						return failure(ctx.Err())
					case <-time.After(i.cfg.RefusalWait):
					}
				}
				continue
			}
			return fmt.Errorf("%s node: %s: %w", ns.name, kindOf(err), failure(err))
		}
		ns.succeeded()
		i.commit(from, to, logs)
		from = to + 1
	}
	i.mu.Lock()
	// Complete means close to the MAIN node's head, whichever node answered.
	filled := mainHead+1 <= i.next+i.cfg.Margin+i.cfg.MaxLag
	i.filled = filled
	if filled {
		i.lastSuccess = i.cfg.Now()
	}
	i.mu.Unlock()
	if !filled && from >= end {
		// The node read everything it has and is still behind the main node: a failure, so the next node is tried.
		return fmt.Errorf("the %s node is behind the main node's head", ns.name)
	}
	return nil
}

func (i *Index) blockNumber(ctx context.Context, n Node) (uint64, error) {
	ctx, cancel := context.WithTimeout(ctx, i.cfg.QueryTimeout)
	defer cancel()
	return n.BlockNumber(ctx)
}

func exclusiveEnd(head, margin uint64) uint64 {
	if head < margin {
		return 0
	}
	return head - margin + 1
}

func failure(err error) error { return rpcerr.Safe(err) }

// commit replaces the stored logs of blocks from..to with the logs the node answered, and moves the cursor to the block
// after to (never back).
func (i *Index) commit(from, to uint64, fresh []types.Log) {
	i.mu.Lock()
	defer i.mu.Unlock()
	kept := i.logs[:0:0]
	for _, l := range i.logs {
		if l.BlockNumber < from || l.BlockNumber > to {
			kept = append(kept, l)
		}
	}
	for _, l := range fresh {
		if l.Removed || l.BlockNumber < from || l.BlockNumber > to {
			continue
		}
		if _, ok := i.cfg.Key(l); ok {
			kept = append(kept, l)
		}
	}
	sort.SliceStable(kept, func(a, b int) bool {
		if kept[a].BlockNumber != kept[b].BlockNumber {
			return kept[a].BlockNumber < kept[b].BlockNumber
		}
		return kept[a].Index < kept[b].Index
	})
	i.logs = dedupe(kept)
	i.next = max(i.next, to+1)
}

// dropFrom removes every stored log at block from or above. The caller holds i.mu.
func (i *Index) dropFrom(block uint64) {
	kept := i.logs[:0:0]
	for _, l := range i.logs {
		if l.BlockNumber < block {
			kept = append(kept, l)
		}
	}
	i.logs = kept
}

// dedupe keeps one log per (block number, block hash, log index) in a sorted slice.
func dedupe(sorted []types.Log) []types.Log {
	// The block hash is part of the key: after a reorg the same block number and log index can name another log.
	type id struct {
		block uint64
		hash  common.Hash
		index uint
	}
	seen := map[id]bool{}
	out := sorted[:0]
	for _, l := range sorted {
		k := id{l.BlockNumber, l.BlockHash, l.Index}
		if !seen[k] {
			seen[k] = true
			out = append(out, l)
		}
	}
	return out
}

type kind string

const (
	kindNone     kind = ""
	kindRange    kind = "range refused"
	kindPastHead kind = "range past the node's head"
	kindRate     kind = "rate limited"
	kindOther    kind = "failed"
)

func (k kind) String() string { return string(k) }

// kindOf tells the refusals apart from the node's raw error (its text is read here and never printed). A range refusal is only a
// JSON-RPC answer (never a transport error or an HTTP failure) with code -32701, or one that names a block range or a result cap. A
// past-head refusal, a rate limit, a daily or request limit, a timeout and anything else are other kinds: they back off and change no range.
func kindOf(err error) kind {
	if err == nil {
		return kindNone
	}
	var http rpc.HTTPError
	if errors.As(err, &http) {
		if http.StatusCode == 429 {
			return kindRate
		}
		return kindOther
	}
	msg := strings.ToLower(err.Error())
	switch {
	case strings.Contains(msg, "beyond current head"), strings.Contains(msg, "beyond head"), strings.Contains(msg, "after last block"), strings.Contains(msg, "past head"):
		return kindPastHead
	case strings.Contains(msg, "rate limit"), strings.Contains(msg, "too many requests"), strings.Contains(msg, "429"), strings.Contains(msg, "throttl"):
		return kindRate
	}
	var rpcErr rpc.Error
	if !errors.As(err, &rpcErr) {
		return kindOther // a transport error, a timeout, a cancelled call
	}
	if rpcErr.ErrorCode() == -32701 {
		return kindRange
	}
	for _, s := range []string{"block range", "blocks range", "range too", "range is too", "too wide", "max results", "too many results", "result size", "response size", "query returned more than", "exceeds max results"} {
		if strings.Contains(msg, s) {
			return kindRange
		}
	}
	return kindOther
}
