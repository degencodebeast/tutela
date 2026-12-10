package keeper

import (
	"context"
	"encoding/json"
	"math"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"
)

// Fault 1: "rate limit exceeded" and "extends beyond current head block" are not range refusals.
func TestRangeLimit_isNotRateLimitOrPastHeadText(t *testing.T) {
	if rangeLimit(&rpcErr{-32005, "rate limit exceeded"}) || rangeLimit(&rpcErr{-32602, "block range extends beyond current head block"}) ||
		rangeLimit(&rpcErr{-32000, "daily request limit reached"}) {
		t.Error("a rate limit or a past-head answer was taken as a range refusal")
	}
	for _, m := range []string{"query exceeds max block range 2000", "exceed maximum block range", "block range too large", "query returned more than 10000 results", "Log response size exceeded"} {
		if !rangeLimit(&rpcErr{-32701, m}) {
			t.Errorf("%q is a range refusal", m)
		}
	}
}

type rpcErr struct {
	code int
	msg  string
}

func (e *rpcErr) Error() string  { return e.msg }
func (e *rpcErr) ErrorCode() int { return e.code }

// A node that answers "rate limit exceeded" never has its range shrunk, however many times.
func TestRateLimitAnswers_neverShrinkTheRange(t *testing.T) {
	chain, n := stubChain(t)
	chain.cfg.DeployBlock = 10
	n.value("eth_blockNumber", "0x64")
	n.on("eth_getLogs", func([]json.RawMessage) any { return rpcFail{code: -32005, msg: "rate limit exceeded"} })
	for range 5 {
		if _, _, err := chain.RuleEvents(context.Background(), 11, 100); err == nil {
			t.Fatal("a rate limit answer was no error")
		}
	}
	if s := spanOfMain(chain); s != math.MaxUint64 {
		t.Errorf("the range was shrunk to %d by rate limit answers", s)
	}
}

// Fault 2: the range is kept for each node. A main node with a 10-block limit does not shrink the log node's range, and a long catch-up is
// refused on the small node, not tried.
func TestLogRange_isPerNode_andASmallNodeIsSkippedForALongCatchUp(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.cfg.DeployBlock = 10
	head := uint64(1_000_000)
	main.value("eth_blockNumber", hexutil.EncodeUint64(head))
	logNode.value("eth_blockNumber", hexutil.EncodeUint64(head))
	mainAsked := 0
	main.on("eth_getLogs", func(p []json.RawMessage) any {
		from, to := logRange(t, p)
		mainAsked++
		if to-from+1 > 10 {
			return rpcFail{code: -32701, msg: "exceed maximum block range"}
		}
		return []any{}
	})
	var logWidth uint64
	failLog := true
	logNode.on("eth_getLogs", func(p []json.RawMessage) any {
		if failLog {
			return rpcFail{code: -32000, msg: "internal error"}
		}
		from, to := logRange(t, p)
		logWidth = max(logWidth, to-from+1)
		return []any{}
	})
	clock := time.Unix(6_000_000, 0)
	chain.now = func() time.Time { return clock }
	ctx := context.Background()
	for range 30 { // the log node is down: the main node answers 10 blocks at a time, and may not be hammered
		_, _, _ = chain.RuleEvents(ctx, 11, 10_010)
	}
	if mainAsked > 40 {
		t.Errorf("the 10-block main node was asked %d times for a catch-up of a million blocks", mainAsked)
	}
	clock = clock.Add(10 * time.Minute) // past the cool-down of the log node
	failLog = false
	if _, cov, err := chain.RuleEvents(ctx, 11, 10_010); err != nil || cov != 10_010 || logWidth < 10_000 {
		t.Errorf("covered %d widest %d err %v: the log node's range was shrunk by the main node's refusals", cov, logWidth, err)
	}
}

// Fault 3: a main node that only refuses logs never moves the reads and sends to the backup.
func TestLogReads_neverChangeTheActiveMainNode(t *testing.T) {
	chain, main := stubChain(t)
	backup := scriptedNode(t)
	bcl, _ := rpc.Dial(backup.srv.URL)
	chain.clients = append(chain.clients, bcl)
	chain.cfg.DeployBlock = 10
	main.on("eth_getLogs", func([]json.RawMessage) any { return rpcFail{code: -32000, msg: "logs not served"} })
	backup.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	main.value("eth_blockNumber", "0x64")
	backup.value("eth_blockNumber", "0x64")
	if _, _, err := chain.RuleEvents(context.Background(), 11, 100); err != nil {
		t.Fatal(err)
	}
	before := main.calls["eth_getBlockByNumber"]
	if _, err := chain.Head(context.Background()); err != nil {
		t.Fatal(err)
	}
	if main.calls["eth_getBlockByNumber"] != before+1 || backup.calls["eth_getBlockByNumber"] != 0 {
		t.Errorf("after a log read the head read went to the backup (main %d, backup %d)", main.calls["eth_getBlockByNumber"]-before, backup.calls["eth_getBlockByNumber"])
	}
}

// Fault 4: a log node far behind the head is not a complete scan. The keeper falls back to the next node, and when every node is
// behind the scan is not done: an error with its own text, and no healthy heartbeat.
func TestStaleLogNode_isSkipped_andNeverMakesTheFirstScanComplete(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.cfg.DeployBlock = 90
	logNode.value("eth_blockNumber", "0x5") // stuck far behind
	logNode.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	main.value("eth_getBalance", "0x4563918244f40000")
	main.value("eth_blockNumber", "0x64")
	b := addr(5)
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{ruleLog(t, chain, b, 95, 0, false)} })
	beats := &recBeats{}
	alerts := &recAlerts{}
	k := New(chain, DefaultSettings(), alerts, beats, nil)
	_ = k.Tick(context.Background())
	if main.calls["eth_getLogs"] == 0 {
		t.Fatal("the stale log node was trusted: the main node was never asked")
	}
	// Every node behind: not complete, with its own text.
	main.value("eth_blockNumber", "0x5")
	chain2, main2, log2 := logNodeChain(t)
	chain2.cfg.DeployBlock = 90
	log2.value("eth_blockNumber", "0x5")
	main2.value("eth_blockNumber", "0x5")
	main2.value("eth_getBalance", "0x4563918244f40000")
	log2.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	main2.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	beats2, alerts2 := &recBeats{}, &recAlerts{}
	k2 := New(chain2, DefaultSettings(), alerts2, beats2, nil)
	err := k2.Tick(context.Background())
	if err == nil || k2.scanDone || beats2.n != 0 {
		t.Fatalf("err %v scanDone %v beats %d: a scan on a stale node counted as complete", err, k2.scanDone, beats2.n)
	}
	if len(alerts2.got) != 1 || !strings.Contains(alerts2.got[0].Text, "behind") {
		t.Errorf("alerts %+v, want one that says the log nodes are behind", alerts2.got)
	}
}

// Fault 5a: after a reorg another log has the same block number and index; the block hash tells them apart.
func TestReorg_aLogWithTheSameBlockAndIndexButAnotherHash_isApplied(t *testing.T) {
	r := newRig(t)
	a, b := addr(1), addr(2)
	r.f.under(a)
	r.f.under(b)
	r.f.events[11] = nil
	at := r.f.head.Number + 1 - 3
	r.f.events[at] = []RuleEvent{{Borrower: a}}
	r.tick(2)
	r.f.events[at] = []RuleEvent{{Borrower: b, BlockHash: common.Hash{0xee}}} // the block was replaced
	r.tick(2)
	got := map[common.Address]bool{}
	for _, w := range r.k.Watched() {
		got[w] = true
	}
	if !got[a] || !got[b] {
		t.Errorf("watched %v: the log of the replaced block was dropped as a repeat", r.k.Watched())
	}
}

// Fault 5b: a log node that hangs adds at most its own bound to the cycle, then the main node answers.
func TestHangingLogNode_isBounded_thenTheMainNodeAnswers(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.cfg.DeployBlock = 90
	chain.logTimeout = 150 * time.Millisecond
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	logNode.on("eth_blockNumber", func([]json.RawMessage) any { <-release; return "0x64" })
	main.value("eth_blockNumber", "0x64")
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	start := time.Now()
	_, cov, err := chain.RuleEvents(context.Background(), 90, 100)
	if err != nil || cov != 100 {
		t.Fatalf("covered %d err %v: the main node did not answer after the hang", cov, err)
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Errorf("a hanging log node held the cycle for %s", took)
	}
}

// Point 6: a log node on another chain is not used.
func TestStartupCheck_aLogNodeOnTheWrongChain_isNotUsed(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.cfg.DeployBlock = 90
	logNode.value("eth_chainId", "0x1")
	logNode.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	main.value("eth_blockNumber", "0x64")
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	var logs []string
	chain.CheckLogRange(context.Background(), 1000, func(f string, a ...any) { logs = append(logs, sprintf(f, a...)) })
	if !strings.Contains(strings.Join(logs, "\n"), "another chain") {
		t.Errorf("logs %v: the wrong chain was not said", logs)
	}
	asked := logNode.calls["eth_getLogs"]
	if _, _, err := chain.RuleEvents(context.Background(), 90, 100); err != nil {
		t.Fatal(err)
	}
	if logNode.calls["eth_getLogs"] != asked {
		t.Error("a log node on another chain answered a scan")
	}
	for _, l := range logs {
		if strings.Contains(l, "127.0.0.1") {
			t.Errorf("an address in %q", l)
		}
	}
}

// Point 7: an error in the first scan still reads and protects the loans it found, then returns the error, with no heartbeat.
func TestFirstScan_errorAfterFindingALoan_stillProtectsIt_thenReturnsTheError(t *testing.T) {
	r := newRig(t)
	r.k.set.ScanRange = 1000
	r.f.deploy = 1
	r.f.head.Number = 5000
	r.f.under(addr(1)) // the RuleSet is at block 11, in the first range
	calls := 0
	r.f.scanHook = func() {
		if calls++; calls == 2 {
			r.f.ruleErr = errDown
		}
	}
	r.f.block(2)
	err := r.k.Tick(context.Background())
	if err == nil {
		t.Fatal("no error for a first scan that failed")
	}
	if len(r.f.sent) != 1 {
		t.Errorf("sent %d: the loan the scan already found was not protected", len(r.f.sent))
	}
	if r.beats.n != 0 {
		t.Error("a heartbeat went out")
	}
	if len(r.alerts.got) != 1 || strings.Contains(r.alerts.got[0].Text, "knows no loan") {
		t.Errorf("alerts %+v: the text must be true when a loan is known", r.alerts.got)
	}
}

func spanOfMain(c *RealChain) uint64 { return c.spanOf(c.clients[0]) }

var _ = big.NewInt
var _ = crypto.Keccak256
