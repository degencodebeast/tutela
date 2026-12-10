package keeper

import (
	"strings"
	"testing"
	"time"
)

// H1: one lagging "inactive" read right after a RuleSet must not lose the loan for good.
func TestRuleOff_oneLaggingInactiveRead_doesNotLoseTheLoan(t *testing.T) {
	r := newRig(t)
	r.k.set.RuleOffLooks, r.k.set.RuleOffAfter = 2, 10
	r.tick(2)
	b := addr(1)
	r.f.under(b)
	r.f.events[11] = nil
	r.f.events[r.f.head.Number+1] = []RuleEvent{{Borrower: b}}
	good := r.f.loans[b]
	stale := good
	stale.Active = false
	r.f.loans[b] = stale
	r.tick(2)
	r.f.loans[b] = good
	for range 20 {
		r.tick(2)
	}
	if len(r.f.sent) == 0 {
		t.Error("the loan under its trigger with an active rule was never protected")
	}
}

// A rule that really is off is dropped after 2 looks over 10 s of block time, with one log line, and the old RuleSet in the overlap
// does not bring it back.
func TestRuleOff_aRevokedRule_isDroppedOnce_andStaysDropped(t *testing.T) {
	r := newRig(t)
	r.k.set.RuleOffLooks, r.k.set.RuleOffAfter = 2, 10
	b := addr(2)
	r.f.under(b)
	lb := r.f.loans[b]
	lb.Active = false
	r.f.loans[b] = lb
	r.f.events[r.f.head.Number-1] = []RuleEvent{{Borrower: b}}
	r.f.events[r.f.head.Number] = []RuleEvent{{Borrower: b, Revoked: true}}
	r.tick(2)
	r.tick(2)
	if len(r.k.Watched()) != 0 {
		t.Fatal("a hint whose rule reads off was watched")
	}
	for range 40 {
		r.tick(2)
	}
	if len(r.k.Watched()) != 0 {
		t.Errorf("watched %v: the revoked loan was not dropped", r.k.Watched())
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

// H2: a scan cut by the time budget resumes where it stopped. With a range smaller than the overlap, restarting the overlap each cycle
// never moves the cursor.
func TestCutScan_resumesWhereItStopped_withASmallRange(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(7_000_000, 0)
	r.k.now = func() time.Time { return clock }
	r.f.scanHook = func() { clock = clock.Add(time.Second) }
	r.k.set.ScanBudget, r.k.set.ScanRange, r.k.set.ScanOverlap = time.Second, 10, 64
	r.f.deploy, r.f.head.Number = 1, 1000
	r.f.block(2)
	for i := 0; i < 400 && !r.k.scanDone; i++ {
		clock = clock.Add(time.Second)
		_ = r.k.Tick(t.Context())
	}
	if !r.k.scanDone {
		t.Fatalf("the cursor stopped at %d of 1000", r.k.scanned)
	}
}

// A scan that stays far from the head for LogAlertAfter counts as failing: an alert and no heartbeat.
func TestScanNotNearTheHead_forLogAlertAfter_alertsAndSendsNoHeartbeat(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(8_000_000, 0)
	r.k.now = func() time.Time { return clock }
	r.f.scanHook = func() { clock = clock.Add(time.Second) }
	r.k.set.ScanBudget, r.k.set.ScanRange, r.k.set.ScanOverlap, r.k.set.LogAlertAfter = time.Second, 10, 0, time.Minute
	r.f.deploy = 1
	r.f.head.Number = 100
	r.tick(2)
	r.k.scanDone = true // an earlier complete scan; the chain now outruns it
	before := -1
	for range 120 {
		clock = clock.Add(time.Second)
		r.f.head.Number += 1000
		r.tick(2)
		if before < 0 && countAlerts(r, AlertLogsDown) == 1 {
			before = r.beats.n
		}
	}
	if before < 0 {
		t.Fatal("no alert")
	}
	if countAlerts(r, AlertLogsDown) != 1 {
		t.Errorf("%d alerts, want 1", countAlerts(r, AlertLogsDown))
	}
	if r.beats.n != before {
		t.Errorf("heartbeats went on (%d more) while the scan was far behind", r.beats.n-before)
	}
}
