package keeper

import (
	"errors"
	"math/big"
	"strings"
	"testing"
	"time"
)

// Fault B: a failed log query must not stop the protection of loans the keeper already watches.
func TestLogFailure_afterAScan_watchedLoansAreStillProtected(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	// First cycle: the scan works and the loan is found; its health factor is above the trigger, so nothing is sent.
	lr := r.f.loans[b]
	lr.HealthFactor = lr.Trigger
	r.f.loans[b] = lr
	r.tick(2)
	if got := r.k.Watched(); len(got) != 1 {
		t.Fatalf("watched %v", got)
	}
	// The log node fails, and the price falls under the trigger.
	r.f.ruleErr = errors.New("rpc transport error")
	lr.HealthFactor = new(big.Int).Sub(lr.Trigger, big.NewInt(1e16))
	r.f.loans[b] = lr
	r.tick(2)
	if len(r.f.sent) != 1 {
		t.Fatalf("sent %d protects while the log query failed, want 1", len(r.f.sent))
	}
}

// The failure is logged once for the whole episode, not once per cycle; it alerts when it lasts and says when it ends.
func TestLogFailure_loggedOncePerEpisode_alertsIfItLasts_andClears(t *testing.T) {
	r := newRig(t)
	now := time.Unix(1_000_000, 0)
	r.k.now = func() time.Time { return now }
	r.f.under(addr(1))
	r.tick(2) // a complete scan
	r.f.ruleErr = errors.New("rpc transport error")
	for range 30 {
		now = now.Add(5 * time.Second)
		r.tick(2)
	}
	fails := 0
	for _, l := range r.logs {
		if strings.Contains(l, "cannot read the rule logs") {
			fails++
		}
	}
	if fails != 1 {
		t.Errorf("%d failure lines, want 1", fails)
	}
	if n := countAlerts(r, AlertLogsDown); n != 1 {
		t.Errorf("%d log alerts, want 1 after a long failure", n)
	}
	r.f.ruleErr = nil
	now = now.Add(5 * time.Minute)
	r.tick(2)
	if n := countAlerts(r, AlertLogsUp); n != 1 {
		t.Errorf("%d recovery alerts, want 1", n)
	}
}

func countAlerts(r *rig, kind string) int {
	n := 0
	for _, a := range r.alerts.got {
		if a.Kind == kind {
			n++
		}
	}
	return n
}

// A fresh start with no complete scan: loud (log and alert), the cycle says so as an error, and the heartbeat does not report healthy.
func TestLogFailure_onAFreshStart_isLoud_noHealthyHeartbeat(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.ruleErr = errors.New("rpc transport error")
	r.f.block(2)
	err := r.k.Tick(t.Context())
	if err == nil {
		t.Fatal("a fresh start with no scan returned no error")
	}
	if r.beats.n != 0 {
		t.Error("a heartbeat went out with no complete scan")
	}
	if countAlerts(r, AlertLogsDown) != 1 {
		t.Errorf("alerts %+v, want one log alert at once", r.alerts.got)
	}
	if !strings.Contains(strings.Join(r.logs, "\n"), "no complete rule scan") {
		t.Errorf("logs %v do not say that no rule scan is complete", r.logs)
	}
}

// B2: a lagging log node answers a range above its own head with an empty list and no error. The cursor must stay at that
// node's head so the event is read once the node has it.
func TestLaggingLogNode_neverMovesTheCursorPastItsOwnHead(t *testing.T) {
	r := newRig(t)
	r.f.deploy = 10
	r.f.logHead = 50 // the main node is at 100
	b := addr(1)
	r.f.under(b)
	r.f.events[11] = nil
	r.f.events[80] = []RuleEvent{{Borrower: b}}
	r.tick(2)
	if len(r.k.Watched()) != 0 {
		t.Fatal("the event above the log node's head was seen")
	}
	r.f.logHead = 0 // the node has caught up
	r.tick(2)
	if got := r.k.Watched(); len(got) != 1 || got[0] != b {
		t.Fatalf("watched %v after the node caught up: the event at block 80 was skipped for good", got)
	}
}

// An event that a node indexes late (below the cursor) is still found: each scan re-reads an overlap.
func TestOverlap_aLateIndexedEventIsFound(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.events[11] = nil
	r.tick(2)
	r.f.events[r.f.head.Number-2] = []RuleEvent{{Borrower: b}}
	r.tick(2)
	if len(r.k.Watched()) != 1 {
		t.Fatal("an event at a block just under the cursor was never read")
	}
}

// A first scan 1,000,000 blocks past the deploy block does not hold up the cycle: it reads a bounded part each cycle, a loan
// already found is read in the same cycle, and the scan finishes over later cycles.
func TestFirstScan_isBoundedPerCycle_andDoesNotBlockLoansAlreadyFound(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(2_000_000, 0)
	r.k.now = func() time.Time { return clock }
	r.f.scanHook = func() { clock = clock.Add(time.Second) } // each log query takes 1 s
	r.k.set.ScanBudget = 5 * time.Second
	r.f.deploy = 1
	r.f.head.Number = 1_000_000
	b := addr(1)
	r.f.under(b) // the rule is at block 11, in the first range
	r.f.block(2)
	if err := r.k.Tick(t.Context()); err != nil {
		t.Fatalf("tick: %v", err)
	}
	if n := len(r.f.scans); n > 7 {
		t.Errorf("%d log queries in the first cycle, want a bounded few", n)
	}
	if len(r.f.sent) != 1 {
		t.Errorf("sent %d: the loan found in the first range was not protected in the first cycle", len(r.f.sent))
	}
	if r.beats.n != 0 {
		t.Error("a healthy heartbeat went out before the first scan was complete")
	}
	for i := 0; i < 40 && r.beats.n == 0; i++ {
		clock = clock.Add(time.Second)
		r.f.hold = false
		r.tick(2)
	}
	if r.beats.n == 0 {
		t.Error("the first scan never completed")
	}
}

func TestReadEnv_logRPCAndRange(t *testing.T) {
	vars := map[string]string{KeyFileVar: "/k", LogRPCVar: "http://log.invalid/key-abc", LogRangeVar: "500"}
	e, err := ReadEnv(func(k string) string { return vars[k] })
	if err != nil || len(e.LogRPCURLs) != 1 || e.LogRPCURLs[0] != vars[LogRPCVar] || e.LogRange != 500 {
		t.Fatalf("%+v %v", e, err)
	}
	found := false
	for _, s := range e.Secrets() {
		found = found || s == vars[LogRPCVar]
	}
	if !found {
		t.Error("the log node address is not listed as a secret")
	}
	for _, bad := range []string{"0", "-5", "ten", "1.5", "99999999999999999999999"} {
		v2 := map[string]string{KeyFileVar: "/k", LogRangeVar: bad}
		if _, err := ReadEnv(func(k string) string { return v2[k] }); err == nil {
			t.Errorf("%s=%q accepted", LogRangeVar, bad)
		}
	}
	empty, err := ReadEnv(func(k string) string { return map[string]string{KeyFileVar: "/k"}[k] })
	if err != nil || len(empty.LogRPCURLs) != 0 || empty.LogRange != 0 {
		t.Errorf("an empty value is the default: %+v %v", empty, err)
	}
}

// The defaults are made for a chain with a block every 0.2 s.
func TestDefaultSettings_areForFastBlocks(t *testing.T) {
	s := DefaultSettings()
	if s.WaitBlocks != 100 || s.DropAfter != 10 || s.ScanRange != 10_000 || s.ScanOverlap == 0 {
		t.Errorf("WaitBlocks %d DropAfter %d ScanRange %d ScanOverlap %d", s.WaitBlocks, s.DropAfter, s.ScanRange, s.ScanOverlap)
	}
}

// RuleSet then Revoked keeps the right final state; reading the same logs again every cycle changes nothing and prints no line.
func TestOverlap_rereadIsIdempotent_revokeStays_noLinePerCycle(t *testing.T) {
	r := newRig(t)
	a, b := addr(1), addr(2)
	r.f.under(a)
	r.f.under(b)
	r.f.events[96] = []RuleEvent{{Borrower: b, Revoked: true}} // b: RuleSet at 11 (under), then Revoked
	lb := r.f.loans[b]
	lb.Active = false // and the main node agrees
	r.f.loans[b] = lb
	r.f.events[97] = []RuleEvent{{Borrower: a}}
	r.tick(2)
	before := len(r.logs)
	for range 10 {
		r.tick(2)
	}
	if got := r.k.Watched(); len(got) != 1 || got[0] != a {
		t.Fatalf("watched %v, want only the loan whose rule is on", got)
	}
	for _, l := range r.logs[before:] {
		if strings.Contains(l, "rule is off") || strings.Contains(l, "stops watching") {
			t.Errorf("a line per cycle: %q", l)
		}
	}
}

// An old RuleSet in the overlap must not bring back a loan that the keeper dropped because its rule is off now.
func TestOverlap_anOldRuleSet_doesNotBringBackALoanThatIsOff(t *testing.T) {
	r := newRig(t)
	b := addr(3)
	r.f.under(b)
	r.f.events[11] = nil
	r.f.events[r.f.head.Number] = []RuleEvent{{Borrower: b}} // a RuleSet inside every later overlap
	lr := r.f.loans[b]
	lr.Active = false // the guard says the rule is off (revoked by another path)
	r.f.loans[b] = lr
	r.tick(2)
	r.tick(2)
	r.tick(2)
	if got := r.k.Watched(); len(got) != 0 {
		t.Fatalf("watched %v: the old RuleSet brought the loan back", got)
	}
	n := 0
	for _, l := range r.logs {
		if strings.Contains(l, "its rule is not active") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("%d drop lines, want 1", n)
	}
}

// A sent protect is called dropped only after more than one look and at least DropAfter seconds of block time without the hash:
// a lagging node that answers for a moment must not cause a resend.
func TestDropped_needsTenSecondsOfBlockTime_notTwoCycles(t *testing.T) {
	r := newRig(t)
	r.k.set.DropAfter, r.k.set.WaitBlocks = DefaultDropAfter, 1000 // the wait limit is not what is tested
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2) // sent
	r.f.dropped = true
	for range 4 { // looks at 2 s apart: 8 s of block time
		r.tick(2)
	}
	if len(r.f.replaced) != 0 || len(r.f.cancels) != 0 {
		t.Fatalf("resent after under 10 s of block time: replaced %d cancels %d", len(r.f.replaced), len(r.f.cancels))
	}
	r.tick(2) // 10 s since the first look
	r.tick(2)
	if len(r.f.replaced) != 1 {
		t.Fatalf("replaced %d after 10 s of block time, want one resend", len(r.f.replaced))
	}
}

// A node that knows the transaction again resets the count: a lag is not a drop.
func TestDropped_aNodeThatKnowsTheHashAgain_resetsTheCount(t *testing.T) {
	r := newRig(t)
	r.k.set.DropAfter, r.k.set.WaitBlocks = DefaultDropAfter, 1000 // the wait limit is not what is tested
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	for range 4 {
		r.f.dropped = true
		r.tick(2)
		r.f.dropped = false
		r.tick(2)
	}
	r.f.dropped = true
	r.tick(2)
	r.tick(2)
	if len(r.f.replaced) != 0 || len(r.f.cancels) != 0 {
		t.Fatalf("a flickering node caused a resend: replaced %d cancels %d", len(r.f.replaced), len(r.f.cancels))
	}
}

// Logs are hints: a Revoked in the logs must not drop a loan whose rule the main node still says is active.
func TestHintedRevoked_doesNotDropALoanWhoseRuleIsStillActive(t *testing.T) {
	r := newRig(t)
	b := addr(4)
	r.f.under(b) // active on the main node
	r.f.events[50] = []RuleEvent{{Borrower: b, Revoked: true}}
	r.tick(2)
	r.tick(2)
	if got := r.k.Watched(); len(got) != 1 || got[0] != b {
		t.Fatalf("watched %v: a hinted Revoked dropped a loan that the main node says is active", got)
	}
}

func TestReadEnv_pollSeconds(t *testing.T) {
	get := func(v string) func(string) string {
		return func(k string) string { return map[string]string{KeyFileVar: "/k", PollVar: v}[k] }
	}
	if e, err := ReadEnv(get("3")); err != nil || e.Poll != 3*time.Second {
		t.Fatalf("%+v %v", e, err)
	}
	if e, err := ReadEnv(get("")); err != nil || e.Poll != 0 {
		t.Fatalf("an empty value is the default: %+v %v", e, err)
	}
	for _, bad := range []string{"0", "-1", "1.5", "x", "99999"} {
		if _, err := ReadEnv(get(bad)); err == nil {
			t.Errorf("%q accepted", bad)
		}
	}
}
