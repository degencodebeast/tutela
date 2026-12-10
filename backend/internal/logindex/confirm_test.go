package logindex_test

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

	"tutela/backend/internal/logindex"
)

// fakeConfirm is the main node's word on each log, by transaction hash; a hash it has no word on is unknown.
type fakeConfirm struct {
	mu       sync.Mutex
	verdicts map[common.Hash]logindex.Verdict
	calls    int
	hang     bool
}

func (f *fakeConfirm) confirm(ctx context.Context, l types.Log) logindex.Verdict {
	f.mu.Lock()
	f.calls++
	v, hang := f.verdicts[l.TxHash], f.hang
	f.mu.Unlock()
	if hang {
		<-ctx.Done()
		return logindex.VerdictUnknown
	}
	return v
}

func (f *fakeConfirm) say(tx byte, v logindex.Verdict) {
	f.mu.Lock()
	f.verdicts[common.Hash{tx}] = v
	f.mu.Unlock()
}

func (f *fakeConfirm) count() int { f.mu.Lock(); defer f.mu.Unlock(); return f.calls }

type clock struct{ now time.Time }

func (c *clock) Now() time.Time { return c.now }

func confirmIndex(t *testing.T, node *fakeNode, f *fakeConfirm, c *clock, tune func(*logindex.Config)) *logindex.Index {
	return newIndex(t, []logindex.Node{node}, func(cfg *logindex.Config) {
		cfg.Confirm, cfg.Now = f.confirm, c.Now
		if tune != nil {
			tune(cfg)
		}
	})
}

// A log is shown only after the main node confirmed it; until then it is pending for its borrower.
func TestConfirm_aLogShowsOnlyAfterTheMainNodeConfirmsIt(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+5, 0, 1)}}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, nil)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(idx.For(borrowerA)) != 0 || idx.Pending(borrowerA) != 1 {
		t.Fatalf("unconfirmed log: shown %d, pending %d", len(idx.For(borrowerA)), idx.Pending(borrowerA))
	}
	if idx.Pending(common.Hash{9}) != 0 {
		t.Fatal("a pending log of one borrower must not touch another")
	}
	f.say(1, logindex.VerdictMatch)
	c.now = c.now.Add(time.Minute)
	if err := idx.Sync(context.Background()); err != nil {
		t.Fatal(err)
	}
	if len(idx.For(borrowerA)) != 1 || idx.Pending(borrowerA) != 0 {
		t.Fatalf("confirmed log: shown %d, pending %d", len(idx.For(borrowerA)), idx.Pending(borrowerA))
	}
}

// A mismatch is not final: it is rechecked 30 s apart and dropped only at the third, and then it is not read in again.
func TestConfirm_aMismatchIsDroppedOnlyAfterThreeRechecks(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+5, 0, 1)}}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{{1}: logindex.VerdictMismatch}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.Overlap = 200 })
	for k := 1; k <= 3; k++ {
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
		if k < 3 && idx.Pending(borrowerA) != 1 {
			t.Fatalf("after mismatch %d the log must still be pending", k)
		}
		if got := f.count(); got != k {
			t.Fatalf("after pass %d: %d confirm calls", k, got)
		}
		if _ = idx.Sync(context.Background()); f.count() != k {
			t.Fatalf("rechecked before 30 s")
		}
		c.now = c.now.Add(31 * time.Second)
	}
	if idx.Pending(borrowerA) != 0 || len(idx.For(borrowerA)) != 0 {
		t.Fatal("the log must be dropped after the third mismatch")
	}
	_ = idx.Sync(context.Background()) // the overlap reads it again: it stays rejected
	if idx.Pending(borrowerA) != 0 {
		t.Fatal("a dropped log came back")
	}
}

// One pass confirms at most ConfirmPerPass logs, and one hung call is cut at its timeout.
func TestConfirm_isBoundedPerPass_andACallIsCutAtItsTimeout(t *testing.T) {
	var logs []types.Log
	for k := 0; k < 50; k++ {
		logs = append(logs, logAt(deploy+uint64(k)+1, 0, byte(k+1)))
	}
	node := &fakeNode{head: deploy + 100, logs: logs}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.ConfirmPerPass = 20; cfg.MaxUnconfirmed = 100 })
	_ = idx.Sync(context.Background())
	if f.count() != 20 {
		t.Fatalf("%d confirm calls in one pass, want 20", f.count())
	}
	hung := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}, hang: true}
	idx = confirmIndex(t, node, hung, c, func(cfg *logindex.Config) { cfg.ConfirmPerPass = 3; cfg.ConfirmTimeout = 20 * time.Millisecond })
	started := time.Now()
	_ = idx.Sync(context.Background())
	if time.Since(started) > 2*time.Second {
		t.Fatal("hung confirmations held the pass")
	}
}

// Invented logs are capped: only MaxUnconfirmed stay pending, with one log line.
func TestConfirm_capsTheUnconfirmedLogs(t *testing.T) {
	var logs []types.Log
	for k := 0; k < 30; k++ {
		logs = append(logs, logAt(deploy+uint64(k)+1, 0, byte(k+1)))
	}
	var lines []string
	node := &fakeNode{head: deploy + 100, logs: logs}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) {
		cfg.MaxUnconfirmed = 5
		cfg.Logf = func(format string, a ...any) { lines = append(lines, format) }
	})
	_ = idx.Sync(context.Background())
	if got := idx.Pending(borrowerA); got != 5 {
		t.Fatalf("%d pending, want the cap 5", got)
	}
	if len(lines) == 0 || !strings.Contains(strings.Join(lines, "|"), "unconfirmed") {
		t.Fatalf("no log line about the cap: %v", lines)
	}
}

// A confirmed log is not deleted by a re-read that comes back without it; it is dropped only when the main node no longer has it.
func TestConfirm_aConfirmedLogSurvivesAnEmptyReRead_untilMainLosesIt(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+90, 0, 1)}}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{{1}: logindex.VerdictMatch}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.Overlap = 50 })
	if err := idx.Sync(context.Background()); err != nil || len(idx.For(borrowerA)) != 1 {
		t.Fatalf("setup: %v", err)
	}
	node.set(func(n *fakeNode) { n.logs = nil; n.head = deploy + 110 })
	c.now = c.now.Add(time.Minute)
	if err := idx.Sync(context.Background()); err != nil || len(idx.For(borrowerA)) != 1 {
		t.Fatalf("an empty re-read deleted a confirmed log: %v", err)
	}
	f.say(1, logindex.VerdictMismatch)
	for k := 0; k < 3; k++ {
		c.now = c.now.Add(time.Minute)
		_ = idx.Sync(context.Background())
	}
	if len(idx.For(borrowerA)) != 0 {
		t.Fatal("a log the main node lost must be dropped")
	}
}

// With no confirmer (no log node) every log is trusted at once.
func TestConfirm_noConfirmerTrustsTheLogs(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+5, 0, 1)}}
	idx := newIndex(t, []logindex.Node{node}, nil)
	_ = idx.Sync(context.Background())
	if len(idx.For(borrowerA)) != 1 || idx.Pending(borrowerA) != 0 {
		t.Fatal("trusted log missing")
	}
}
