package keeper

import (
	"context"
	"encoding/binary"
	"encoding/json"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
)

// M1: invented RuleSet hints never delay or fail the known loans.
func TestHints_aFloodIsBounded_andNeverFailsAKnownLoan(t *testing.T) {
	r := newRig(t)
	good := addr(1)
	r.f.under(good)
	r.f.batchErrOver = 100 // a combined read of known loans and a flood fails
	for i := 0; i < 20_000; i++ {
		var b common.Address
		binary.BigEndian.PutUint32(b[:], uint32(i+1000))
		r.f.events[12+uint64(i%80)] = append(r.f.events[12+uint64(i%80)], RuleEvent{Borrower: b})
	}
	r.tick(2)
	if r.f.maxBatch > 100 {
		t.Errorf("one read asked for %d loans: the flood joined the known loans' read", r.f.maxBatch)
	}
	if len(r.f.sent) != 1 {
		t.Errorf("sent %d: the known loan was not protected through the flood", len(r.f.sent))
	}
	if len(r.k.Watched()) != 1 {
		t.Errorf("%d watched: an invented hint became a watched loan", len(r.k.Watched()))
	}
	if countAlerts(r, AlertHintsDropped) != 1 {
		t.Errorf("%d alerts for the dropped hints, want 1", countAlerts(r, AlertHintsDropped))
	}
}

// A hint becomes a watched loan only after ruleOf on the main node says active; a hint that reads off waits, then is dropped with one line.
func TestHints_becomeWatchedOnlyWhenTheRuleReadsActive(t *testing.T) {
	r := newRig(t)
	r.k.set.RuleOffLooks, r.k.set.RuleOffAfter = 2, 10
	b := addr(7)
	r.f.under(b)
	good := r.f.loans[b]
	off := good
	off.Active = false
	r.f.loans[b] = off
	r.tick(2)
	if len(r.k.Watched()) != 0 {
		t.Fatal("a hint whose rule reads off was watched")
	}
	r.f.loans[b] = good
	r.tick(2)
	if got := r.k.Watched(); len(got) != 1 || got[0] != b {
		t.Fatalf("watched %v after the rule read active", got)
	}
}

// M3: a huge TUTELA_LOG_RANGE is refused at start, and the scan arithmetic does not overflow.
func TestLogRange_hugeValueIsRefused_andDoesNotOverflowTheScan(t *testing.T) {
	for _, v := range []string{"18446744073709551615", "100001", "9223372036854775808"} {
		if _, err := ReadEnv(func(k string) string { return map[string]string{KeyFileVar: "/k", LogRangeVar: v}[k] }); err == nil {
			t.Errorf("%s=%s accepted", LogRangeVar, v)
		}
	}
	if _, err := ReadEnv(func(k string) string { return map[string]string{KeyFileVar: "/k", LogRangeVar: "100000"}[k] }); err != nil {
		t.Errorf("100000 refused: %v", err)
	}
	r := newRig(t)
	r.k.set.ScanRange = math.MaxUint64
	b := addr(1)
	r.f.under(b)
	r.tick(2)
	if len(r.k.Watched()) != 1 || !r.k.scanDone {
		t.Errorf("watched %v scanDone %v: an overflowing range lost the scan", r.k.Watched(), r.k.scanDone)
	}
}

// L1: a head that moves back (a lagging node) must not underflow and send an extra cancel.
func TestRecovery_aHeadThatMovesBack_sendsNoExtraCancel(t *testing.T) {
	r := newRig(t)
	r.f.hold = true
	sent := r.f.newSent(3, nil)
	r.k.recovery = []*recovering{{sent: sent, hashes: []common.Hash{sent.Hash}, sentBlock: 100}}
	r.k.advanceRecovery(context.Background(), Head{Number: 90, Time: 1})
	if len(r.f.cancels) != 0 {
		t.Errorf("%d cancels after a head that moved back", len(r.f.cancels))
	}
}

// M2: a shrunk or skipped node is tried again at the configured size after a cool-down.
func TestLogRange_aShrunkNodeIsTriedAgainAtFullSizeAfterACoolDown(t *testing.T) {
	chain, _ := stubChain(t)
	clock := time.Unix(9_000_000, 0)
	chain.now = func() time.Time { return clock }
	cl := chain.clients[0]
	chain.shrink(cl, 1)
	if chain.spanOf(cl) != 1 {
		t.Fatal("setup")
	}
	clock = clock.Add(10 * time.Minute)
	if got := chain.spanOf(cl); got != math.MaxUint64 {
		t.Errorf("span %d after the cool-down, want the configured size", got)
	}
}

// M4: a hanging log node is skipped for a growing cool-down, and one alert says it is down although main answers.
func TestLogNode_afterATimeout_isSkippedDuringACoolDown_andOneAlertSaysItIsDown(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.cfg.DeployBlock = 90
	chain.logTimeout = 50 * time.Millisecond
	clock := time.Unix(9_500_000, 0)
	chain.now = func() time.Time { return clock }
	logNode.on("eth_blockNumber", func([]json.RawMessage) any { time.Sleep(200 * time.Millisecond); return "0x64" })
	main.value("eth_blockNumber", "0x64")
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	main.value("eth_getBalance", "0x4563918244f40000")
	ctx := context.Background()
	if _, _, err := chain.RuleEvents(ctx, 90, 100); err != nil {
		t.Fatal(err)
	}
	asked := snapshot(logNode)["eth_blockNumber"]
	start := time.Now()
	if _, _, err := chain.RuleEvents(ctx, 90, 100); err != nil {
		t.Fatal(err)
	}
	if snapshot(logNode)["eth_blockNumber"] != asked || time.Since(start) > 40*time.Millisecond {
		t.Errorf("the failed log node was asked again at once (%d calls, %s)", logNode.calls["eth_blockNumber"]-asked, time.Since(start))
	}
	clock = clock.Add(5 * time.Minute)
	_, _, _ = chain.RuleEvents(ctx, 90, 100)
	time.Sleep(500 * time.Millisecond) // the stub counts a call when it gets the lock
	if snapshot(logNode)["eth_blockNumber"] == asked {
		t.Error("the log node was never tried again")
	}
	// The keeper alerts once that the log node is down while main still answers.
	al := &recAlerts{}
	set := DefaultSettings()
	set.ScanEvery, set.LogAlertAfter = 0, time.Minute
	k := New(chain, set, al, nil, nil)
	k.now = func() time.Time { return clock }
	for range 6 {
		clock = clock.Add(30 * time.Second)
		_ = k.Tick(ctx)
	}
	n := 0
	for _, a := range al.got {
		if a.Kind == AlertLogsDown && strings.Contains(a.Text, "log node") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("%d log node alerts, want 1: %+v", n, al.got)
	}
}

// M4: the time budget is checked inside the read, so a cycle never exceeds it by a whole query.
func TestScanBudget_isCheckedInsideTheRead(t *testing.T) {
	r := newRig(t)
	r.f.scanBlock = true
	r.k.set.ScanBudget, r.k.set.ScanRange = 100*time.Millisecond, 10
	r.f.deploy, r.f.head.Number = 1, 1000
	r.f.block(2)
	start := time.Now()
	_ = r.k.Tick(context.Background())
	if took := time.Since(start); took > time.Second {
		t.Errorf("the cycle took %s with a 100 ms scan budget", took)
	}
	if countAlerts(r, AlertLogsDown) != 0 {
		t.Error("a budget cut was reported as a failure")
	}
}

// L2: the startup check is bounded as a whole.
func TestStartupCheck_isBoundedAsAWhole(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	chain.checkTimeout = 200 * time.Millisecond
	hang := func([]json.RawMessage) any { time.Sleep(2 * time.Second); return "0x64" }
	logNode.on("eth_chainId", hang)
	main.on("eth_blockNumber", hang)
	start := time.Now()
	chain.CheckLogRange(context.Background(), 1000, func(string, ...any) {})
	if took := time.Since(start); took > time.Second {
		t.Errorf("the startup check took %s", took)
	}
}
