package logindex_test

import (
	"context"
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

// Nothing is dropped for a cap. 251 real logs in one fill all show in the end; until then their borrower's page is pending and, past the
// bound, the whole index is not complete.
func TestConfirm_251RealLogsAllShowInTheEnd_andNothingSaysCompleteBefore(t *testing.T) {
	var logs []types.Log
	f := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}
	for k := 0; k < 251; k++ {
		tx := common.Hash{byte(k), byte(k >> 8), 1}
		l := logAt(deploy+uint64(k)+1, 0, 0)
		l.TxHash = tx
		logs = append(logs, l)
		f.verdicts[tx] = logindex.VerdictMatch
	}
	node := &fakeNode{head: deploy + 1_000, logs: logs}
	c := &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.MaxUnconfirmed = 200 })
	passes := 0
	for ; passes < 100 && len(idx.For(borrowerA)) < 251; passes++ {
		if err := idx.Sync(context.Background()); err != nil {
			t.Fatal(err)
		}
		if shown := len(idx.For(borrowerA)); shown < 251 && idx.Pending(borrowerA) == 0 {
			t.Fatalf("pass %d: %d shown and none pending: a log vanished", passes, shown)
		}
	}
	if len(idx.For(borrowerA)) != 251 {
		t.Fatalf("%d logs shown after %d passes, want 251", len(idx.For(borrowerA)), passes)
	}
	if !idx.Status().Complete {
		t.Fatal("not complete after every log was confirmed")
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

// M9: re-reads that keep missing a confirmed log must not skip its 30 s wait: ten passes in one second ask the main node once.
func TestConfirm_aLostLogIsRecheckedOnlyEvery30Seconds(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+90, 0, 1)}}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{{1}: logindex.VerdictMatch}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.Overlap = 50 })
	_ = idx.Sync(context.Background())
	node.set(func(n *fakeNode) { n.logs = nil })
	f.say(1, logindex.VerdictMismatch)
	before := f.count()
	for k := 0; k < 10; k++ {
		node.set(func(n *fakeNode) { n.head++ })
		c.now = c.now.Add(100 * time.Millisecond)
		_ = idx.Sync(context.Background())
	}
	if asked := f.count() - before; asked > 1 {
		t.Fatalf("%d checks in one second: the 30 s wait was skipped", asked)
	}
	if len(idx.For(borrowerA)) != 1 {
		t.Fatal("a shown log went after one mismatch")
	}
}

// A log the main node once confirmed and later lost may come back from a re-read: it is not rejected for good.
func TestConfirm_aDroppedConfirmedLogCanComeBack(t *testing.T) {
	node := &fakeNode{head: deploy + 100, logs: []types.Log{logAt(deploy+90, 0, 1)}}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{{1}: logindex.VerdictMatch}}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.Overlap = 50 })
	_ = idx.Sync(context.Background())
	node.set(func(n *fakeNode) { n.logs = nil })
	f.say(1, logindex.VerdictMismatch)
	for k := 0; k < 5; k++ {
		node.set(func(n *fakeNode) { n.head++ })
		c.now = c.now.Add(time.Minute)
		_ = idx.Sync(context.Background())
	}
	if len(idx.For(borrowerA)) != 0 {
		t.Fatal("setup: the log must be dropped")
	}
	node.set(func(n *fakeNode) { n.logs = []types.Log{logAt(deploy+90, 0, 1)}; n.head++ })
	f.say(1, logindex.VerdictMatch)
	c.now = c.now.Add(time.Minute)
	_ = idx.Sync(context.Background())
	c.now = c.now.Add(time.Minute)
	_ = idx.Sync(context.Background())
	if len(idx.For(borrowerA)) != 1 {
		t.Fatal("a log the main node confirms again must show again")
	}
}

// L8: the whole confirmation step is bounded, whatever the number of hung checks.
func TestConfirm_theWholeStepIsBounded(t *testing.T) {
	var logs []types.Log
	for k := 0; k < 20; k++ {
		logs = append(logs, logAt(deploy+uint64(k)+1, 0, byte(k+1)))
	}
	node := &fakeNode{head: deploy + 100, logs: logs}
	f, c := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}, hang: true}, &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.ConfirmBudget = 60 * time.Millisecond })
	started := time.Now()
	_ = idx.Sync(context.Background())
	if time.Since(started) > 2*time.Second {
		t.Fatal("20 hung checks held the pass")
	}
}

// A flood of invented logs touches only its own borrower: every other page stays complete. Past the memory bound the extra logs are not
// stored but still hold their borrower in "reading". The flood clears by itself after its mismatches, and the borrower is complete again.
func TestConfirm_aFloodHoldsOnlyItsOwnBorrower_andClearsByItself(t *testing.T) {
	borrowerB := common.HexToHash("0xb0b")
	var logs []types.Log
	f := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}
	for k := 0; k < 120; k++ {
		tx := common.Hash{byte(k), byte(k >> 8), 7}
		l := logAt(deploy+uint64(k)+1, 0, 0)
		l.TxHash = tx
		logs = append(logs, l)
		f.verdicts[tx] = logindex.VerdictMismatch
	}
	real := logAt(deploy+500, 0, 9)
	real.Topics = []common.Hash{{1}, borrowerB}
	f.verdicts[real.TxHash] = logindex.VerdictMatch
	logs = append(logs, real)
	node := &fakeNode{head: deploy + 1_000, logs: logs}
	c := &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) {
		cfg.MaxUnconfirmed = 50
		cfg.Key = func(l types.Log) (common.Hash, bool) { return l.Topics[1], true }
	})
	for k := 0; k < 4; k++ {
		_ = idx.Sync(context.Background())
		c.now = c.now.Add(time.Second)
		if !idx.Status().Complete {
			t.Fatalf("pass %d: the flood made the whole index incomplete", k)
		}
		if idx.Pending(borrowerA) == 0 {
			t.Fatalf("pass %d: the flooded borrower is not pending", k)
		}
	}
	if len(idx.For(borrowerB)) != 1 || idx.Pending(borrowerB) != 0 {
		t.Fatal("another borrower's real log is held back by the flood")
	}
	for k := 0; k < 300 && !(idx.Pending(borrowerA) == 0); k++ {
		_ = idx.Sync(context.Background())
		c.now = c.now.Add(31 * time.Second)
	}
	if idx.Pending(borrowerA) != 0 || len(idx.For(borrowerA)) != 0 {
		t.Fatalf("the flood did not clear: pending %d", idx.Pending(borrowerA))
	}
}

// M10: when room returns and the skipped blocks are queued to be read again, the index is not complete until that re-read ran, so a
// borrower whose log was not stored never reads "none found" in between.
func TestConfirm_notCompleteBetweenTheRewindAndTheReRead(t *testing.T) {
	var logs []types.Log
	f := &fakeConfirm{verdicts: map[common.Hash]logindex.Verdict{}}
	for k := 0; k < 8; k++ {
		l := logAt(deploy+uint64(k)+1, 0, 0)
		l.TxHash = common.Hash{byte(k), 5}
		logs = append(logs, l)
		f.verdicts[l.TxHash] = logindex.VerdictMatch
	}
	node := &fakeNode{head: deploy + 100, logs: logs}
	c := &clock{time.Unix(1_000_000, 0)}
	idx := confirmIndex(t, node, f, c, func(cfg *logindex.Config) { cfg.MaxUnconfirmed = 5 })
	_ = idx.Sync(context.Background()) // 5 stored and confirmed, 3 not stored
	_ = idx.Sync(context.Background()) // room again: the blocks are queued for a re-read, which runs in the next pass
	if idx.Status().Complete && len(idx.For(borrowerA)) < 8 && idx.Pending(borrowerA) == 0 {
		t.Fatalf("complete with %d of 8 logs and nothing pending: it would say none found", len(idx.For(borrowerA)))
	}
	_ = idx.Sync(context.Background())
	if len(idx.For(borrowerA)) != 8 || !idx.Status().Complete {
		t.Fatalf("after the re-read: %d logs, status %+v", len(idx.For(borrowerA)), idx.Status())
	}
}
