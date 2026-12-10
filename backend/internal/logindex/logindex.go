// Package logindex keeps the guard's Receipt logs and the spoke's LiquidationCall logs of every borrower in memory, so a loan
// page read makes no log query. One background loop reads blocks from the deploy block to the head in bounded ranges and
// then keeps up. The state is small: where the next unread block is (Next), whether the last pass reached the head
// (filled), and when a pass last worked (LastSuccess).
//
// The rules that keep it honest:
//   - A range is never wider than the node accepts. A node that refuses a range as too large gets a smaller one.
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
	"math/big"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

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

// Index is safe for concurrent use.
type Index struct {
	cfg    Config
	syncMu sync.Mutex // one pass at a time

	mu          sync.RWMutex
	logs        []types.Log // oldest first by block, then log index
	next        uint64
	rng         uint64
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
	return &Index{cfg: cfg, next: cfg.From, rng: cfg.Range}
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

// Sync runs one pass: it reads from the cursor to the head, trying each node in turn until one answers. It returns the
// last node's error when none does; whatever was read before the failure stays.
func (i *Index) Sync(ctx context.Context) error {
	i.syncMu.Lock()
	defer i.syncMu.Unlock()
	var err error
	for _, n := range i.cfg.Nodes {
		if err = i.syncOn(ctx, n); err == nil {
			return nil
		}
		if ctx.Err() != nil {
			break
		}
	}
	if err == nil {
		err = errors.New("no log node")
	}
	return err
}

func (i *Index) syncOn(ctx context.Context, n Node) error {
	head, err := n.BlockNumber(ctx)
	if err != nil {
		return rpcerr.Safe(err)
	}
	// end is the first block that is NOT read: the head less the margin.
	var end uint64
	if head >= i.cfg.Margin {
		end = head - i.cfg.Margin + 1
	}
	i.mu.Lock()
	if end < i.next && i.next-end > i.cfg.Overlap {
		// The chain is shorter than what was read: drop what is above it and read again.
		i.dropFrom(end)
		i.next = max(end, i.cfg.From)
	}
	from := i.next - min(i.cfg.Overlap, i.next-i.cfg.From)
	rng := i.rng
	i.mu.Unlock()

	for from < end {
		to := min(from+rng-1, end-1)
		logs, err := n.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(to),
			Addresses: i.cfg.Addresses, Topics: [][]common.Hash{i.cfg.Topic0},
		})
		if err != nil {
			if rng > 1 && rangeRefused(err) {
				rng = max(1, rng/2)
				i.mu.Lock()
				i.rng = rng
				i.mu.Unlock()
				continue
			}
			return rpcerr.Safe(err)
		}
		i.commit(from, to, logs)
		from = to + 1
	}
	i.mu.Lock()
	i.filled = true
	i.lastSuccess = i.cfg.Now()
	i.mu.Unlock()
	return nil
}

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

// dedupe keeps one log per (transaction hash, log index) in a sorted slice.
func dedupe(sorted []types.Log) []types.Log {
	type id struct {
		tx    common.Hash
		index uint
	}
	seen := map[id]bool{}
	out := sorted[:0]
	for _, l := range sorted {
		k := id{l.TxHash, l.Index}
		if !seen[k] {
			seen[k] = true
			out = append(out, l)
		}
	}
	return out
}

// rangeRefused says whether a node refused a log query because the block range (or the answer) was too large. A rate
// limit is not one: a smaller range would only make more requests.
func rangeRefused(err error) bool {
	msg := strings.ToLower(err.Error())
	if strings.Contains(msg, "rate") || strings.Contains(msg, "too many requests") || strings.Contains(msg, "429") {
		return false
	}
	for _, s := range []string{"range", "too large", "too many", "exceed", "limit", "more than", "response size", "too big"} {
		if strings.Contains(msg, s) {
			return true
		}
	}
	return false
}
