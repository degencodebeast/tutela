package keeper

import (
	"context"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// Uncut first: the first simulation is maxRepay = the budget left; it passes, so it is sent as it was simulated.
func TestUncutFirst_simulatesTheBudgetLeft_andSendsThatCall(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(750)
	r.f.borrower[b] = br
	r.tick(2)
	if len(r.f.sims) != 1 || r.f.sims[0].max.Cmp(usdc(750)) != 0 {
		t.Fatalf("sims %+v, want exactly one at the budget left", r.f.sims)
	}
	if len(r.f.sent) != 1 || r.f.sent[0].max.Cmp(usdc(750)) != 0 || r.f.sent[0].zero {
		t.Fatalf("sent %+v, want the simulated call", r.f.sent)
	}
	if r.k.Status(b).Kind != KindProtected {
		t.Errorf("status %+v", r.k.Status(b))
	}
}

// The cut path: the uncut size oversells; the search brackets the largest passing size (800 repay: 400 passes, 800 does not)
// and bisects it. The largest passing size here is 700 USDC; the coarse search sent 75% of 400 = 300.
func TestCutPath_whenUncutOversells_bisectsToTheLargestPassingSize(t *testing.T) {
	r := newRig(t)
	b := addr(2)
	r.f.under(b)
	boundary := usdc(700)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if len(r.f.sent) != 1 {
		t.Fatalf("sent %+v, want one call", r.f.sent)
	}
	got := r.f.sent[0].max
	// The bisected largest is within one MIN_REPAY (5 USDC) under 700; the call is 75% of it.
	lo, hi := new(big.Int).Div(new(big.Int).Mul(usdc(695), big.NewInt(75)), big.NewInt(100)), new(big.Int).Div(new(big.Int).Mul(boundary, big.NewInt(75)), big.NewInt(100))
	if got.Cmp(lo) < 0 || got.Cmp(hi) > 0 {
		t.Fatalf("sent %s, want 75%% of a largest passing size in 695..700 USDC (%s..%s)", got, lo, hi)
	}
	if got.Cmp(usdc(300)) <= 0 {
		t.Errorf("sent %s, not above the coarse search's 300 USDC", got)
	}
	if first := r.f.sims[0].max; first.Cmp(usdc(1000)) != 0 {
		t.Errorf("first simulation at %s, want the uncut budget left 1000 USDC", first)
	}
}

// Overnight basis: a pool below the oracle makes big sizes oversell; the keeper finds a size that sells, close to the edge.
func TestOvernightBasis_keeperFindsASizeThatSells(t *testing.T) {
	r := newRig(t)
	b := addr(3)
	r.f.under(b)
	boundary := usdc(130)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=2, maxStockIn=1)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	// 75% of a largest passing size in 125..130 USDC.
	if len(r.f.sent) != 1 || r.f.sent[0].max.Cmp(new(big.Int).Div(new(big.Int).Mul(usdc(125), big.NewInt(75)), big.NewInt(100))) < 0 || r.f.sent[0].max.Cmp(new(big.Int).Div(new(big.Int).Mul(boundary, big.NewInt(75)), big.NewInt(100))) > 0 {
		t.Fatalf("sent %+v, want 75%% of a largest passing size in 125..130 USDC", r.f.sent)
	}
}

// The search is eth_call only: while size() looks for a size, no transaction has been sent.
func TestCutPath_searchNeverSends_beforeTheSearchEnds(t *testing.T) {
	r := newRig(t)
	b := addr(30)
	r.f.under(b)
	boundary := usdc(333)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if len(r.f.sent) != 0 || len(r.f.replaced) != 0 {
			t.Errorf("a transaction was sent before the search ended (sent %d)", len(r.f.sent))
		}
		if max.Cmp(boundary) > 0 {
			return refuse("SaleShort", "SaleShort(got=1, want=2)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if len(r.f.sims) < 3 || len(r.f.sent) != 1 {
		t.Fatalf("sims %d sent %d", len(r.f.sims), len(r.f.sent))
	}
}

// The try bound: a huge repay with nothing near passing still ends in at most MaxSizeTries simulations after the uncut one,
// and no simulation is under MIN_REPAY.
func TestCutPath_triesAreBounded_andNeverUnderMinRepay(t *testing.T) {
	r := newRig(t)
	b := addr(31)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(50_000_000)
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{Repay: usdc(50_000_000), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
	}
	boundary := usdc(6) // passes only just over MIN_REPAY
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if n := len(r.f.sims); n > 1+MaxSizeTries {
		t.Fatalf("%d simulations, want at most %d", n, 1+MaxSizeTries)
	}
	for _, c := range r.f.sims[1:] {
		if c.max.Cmp(usdc(5)) < 0 {
			t.Fatalf("simulated %s, under MIN_REPAY", c.max)
		}
	}
}

// A search that the bound stops early still sends the best passing size it found, and that size passes.
func TestCutPath_tryBoundStopsTheBisection_sendsTheBestPassingSize(t *testing.T) {
	r := newRig(t)
	b := addr(32)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(50_000_000)
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{Repay: usdc(50_000_000), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
	}
	boundary := usdc(30_000_000)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if n := len(r.f.sims); n != 1+MaxSizeTries+1 { // the uncut one, the bounded bisection, and the first share (it passes)
		t.Fatalf("%d simulations, want the bound %d to stop the search", n, 1+MaxSizeTries+1)
	}
	if len(r.f.sent) != 1 || r.f.sent[0].max.Cmp(boundary) > 0 || r.f.sent[0].max.Cmp(usdc(21_000_000)) < 0 {
		t.Fatalf("sent %+v, want 75%% of a passing size just under 30,000,000 USDC", r.f.sent)
	}
}

func TestSmallRemainder_underMinRepay_waitsForTheNextWindow_noRetryNoCountNoSpam(t *testing.T) {
	r := newRig(t)
	b := addr(4)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = big.NewInt(4_990_000) // 4.99 USDC, under the 5 USDC minimum
	br.Budget = Budget{WindowStart: r.f.head.Time, CooldownEnds: 0}
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{}, refuse("RepayBelowMinimum", "RepayBelowMinimum(repay=4990000, minimumRepay=5000000)")
	}
	r.tick(2)
	previews := r.f.previews
	for range 10 {
		r.tick(2) // 20 s of the 120 s window
	}
	if r.f.previews != previews || len(r.f.sims) != 0 || len(r.f.sent) != 0 {
		t.Fatalf("previews %d (was %d), sims %d, sent %d: the remainder must wait with no check", r.f.previews, previews, len(r.f.sims), len(r.f.sent))
	}
	if s := r.k.Status(b); s.Kind != KindWaiting || s.Failures != 0 || len(r.alerts.got) != 0 {
		t.Errorf("status %+v alerts %v", s, r.alerts.got)
	}
	// The window ends: a fresh budget, and the keeper acts.
	br.BudgetLeft, br.Budget = usdc(1000), Budget{}
	r.f.borrower[b] = br
	r.f.preview = newFake().preview
	r.tick(200)
	if len(r.f.sent) != 1 {
		t.Errorf("sent %d after the window ended", len(r.f.sent))
	}
}

// The two exceptions: a remainder under the minimum that the guard allows (the full debt or the repay to target) is sent.
func TestSmallRemainder_theGuardAllowsIt_isSent(t *testing.T) {
	r := newRig(t)
	b := addr(5)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = big.NewInt(3_210_000)
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{Repay: big.NewInt(3_210_000), Tip: big.NewInt(64_200)}, loan.SimResult{OK: true}
	}
	r.tick(2)
	if len(r.f.sent) != 1 || r.f.sent[0].max.Cmp(big.NewInt(3_210_000)) != 0 {
		t.Fatalf("sent %+v", r.f.sent)
	}
}

func TestWaits_budgetUsedAndInCooldown_neverCountTowardN_forTheirWholeLength(t *testing.T) {
	for _, name := range []string{"WindowBudgetUsed", "InCooldown"} {
		t.Run(name, func(t *testing.T) {
			r := newRig(t)
			b := addr(6)
			r.f.under(b)
			r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return refuse(name, name+"(x=1)") }
			start := r.f.head.Time
			br := r.f.borrower[b]
			br.Budget = Budget{WindowStart: start, CooldownEnds: start + 900}
			r.f.borrower[b] = br
			for range 12 {
				r.tick(70) // far longer than 3 retries; the wait runs to its end
			}
			if s := r.k.Status(b); s.Failures != 0 || s.Kind == KindStuck {
				t.Errorf("status %+v", s)
			}
			if len(r.alerts.got) != 0 {
				t.Errorf("alerts %v", r.alerts.got)
			}
		})
	}
}

// A call that reverts WindowBudgetUsed at simulation time waits until the window ends, with no count.
func TestWaits_simulationRefusal_waitsToTheWindowEnd(t *testing.T) {
	r := newRig(t)
	b := addr(7)
	r.f.under(b)
	start := r.f.head.Time
	br := r.f.borrower[b]
	br.Budget = Budget{WindowStart: start}
	r.f.borrower[b] = br
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("WindowBudgetUsed", "WindowBudgetUsed(repaidInWindow=1, repay=2, cap=3)")
	}
	r.tick(2)
	if s := r.k.Status(b); s.Kind != KindWaiting || s.WakeAt != start+120 {
		t.Fatalf("status %+v, want waiting to %d", s, start+120)
	}
	sims := len(r.f.sims)
	r.tick(2)
	if len(r.f.sims) != sims {
		t.Error("simulated again inside the wait")
	}
}

// the jump wait does not count for 120 s, then counts.
func TestJumpWait_doesNotCountFor120s_thenCounts(t *testing.T) {
	r := newRig(t)
	b := addr(8)
	r.f.under(b)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("Oversell", "Oversell(stockIn=9, maxStockIn=8)")
	}
	r.tick(2) // starts the wait
	for range 50 {
		r.tick(2) // 100 s later
	}
	if s := r.k.Status(b); s.Detail != "Waiting for prices to settle" || s.Failures != 0 || s.Kind != KindWaiting {
		t.Fatalf("status %+v after 100 s", s)
	}
	for range 15 { // past 120 s
		r.tick(2)
	}
	if s := r.k.Status(b); s.Failures == 0 {
		t.Fatalf("status %+v: the wait never began to count", s)
	}
	if len(r.f.sent) != 0 {
		t.Error("sent during the jump wait")
	}
}

// an empty-data revert is a read failure, retried next tick, never counted and never a stuck alert.
func TestEmptyDataRevert_isAReadFailure_neverCounted(t *testing.T) {
	r := newRig(t)
	b := addr(9)
	r.f.under(b)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return loan.SimResult{Reason: "reverted without a reason", Empty: true}
	}
	for range 8 {
		r.tick(2)
	}
	if s := r.k.Status(b); s.Failures != 0 || s.Kind == KindStuck || len(r.alerts.got) != 0 {
		t.Fatalf("status %+v alerts %v", s, r.alerts.got)
	}
	if len(r.f.sims) != 8 {
		t.Errorf("%d simulations, want one per tick (retry each tick)", len(r.f.sims))
	}
	found := false
	for _, l := range r.logs {
		found = found || strings.Contains(l, "no error data")
	}
	if !found {
		t.Error("the read failure was not logged")
	}
}

// R20, R54: N counted failures raise one stuck alert with the reason, then back-off, and the size does not change.
func TestStuck_afterNFailures_oneAlertWithTheReason_thenBackoff_noSizeChange(t *testing.T) {
	r := newRig(t)
	b := addr(10)
	r.f.under(b)
	const reason = "FeedTooOld(reserveId=5, updatedAt=1700000000)"
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return refuse("FeedTooOld", reason) }
	for range 3 {
		r.tick(2)
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertProtectStuck || !strings.Contains(r.alerts.got[0].Text, reason) || r.alerts.got[0].Borrower != b {
		t.Fatalf("alerts %+v", r.alerts.got)
	}
	s := r.k.Status(b)
	if s.Kind != KindStuck || s.Failures != 3 || s.WakeAt <= r.f.head.Time {
		t.Fatalf("status %+v", s)
	}
	simsAtStuck := len(r.f.sims)
	r.tick(2)
	r.tick(2)
	if len(r.f.sims) != simsAtStuck {
		t.Error("simulated during the back-off")
	}
	for _, c := range r.f.sims {
		if c.max.Cmp(usdc(1000)) != 0 {
			t.Errorf("size changed to %s", c.max)
		}
	}
	// Back-off ends, the same failure comes back: still one alert in total, and the back-off grows.
	first := s.WakeAt - r.f.head.Time
	r.tick(first + 1)
	if len(r.alerts.got) != 1 {
		t.Errorf("alerts %d, want 1", len(r.alerts.got))
	}
	if s2 := r.k.Status(b); s2.WakeAt-r.f.head.Time <= first {
		t.Errorf("back-off %d did not grow from %d", s2.WakeAt-r.f.head.Time, first)
	}
}

func TestStuck_clearsWhenTheHealthFactorIsBackAtTheTrigger(t *testing.T) {
	r := newRig(t)
	b := addr(11)
	r.f.under(b)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("ReservePaused", "ReservePaused(reserveId=5)")
	}
	for range 3 {
		r.tick(2)
	}
	lr := r.f.loans[b]
	lr.HealthFactor = big.NewInt(1.16e18)
	r.f.loans[b] = lr
	r.tick(2)
	if s := r.k.Status(b); s.Kind != KindWatching || s.Failures != 0 {
		t.Fatalf("status %+v", s)
	}
}

func TestStuck_clearsWhenTheCauseIsGone(t *testing.T) {
	r := newRig(t)
	b := addr(12)
	r.f.under(b)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("ReservePaused", "ReservePaused(reserveId=5)")
	}
	for range 3 {
		r.tick(2)
	}
	r.f.simulate = newFake().simulate
	r.tick(700) // past the back-off
	if len(r.f.sent) != 1 || r.k.Status(b).Kind != KindProtected || r.k.Status(b).Failures != 0 {
		t.Fatalf("sent %d status %+v", len(r.f.sent), r.k.Status(b))
	}
}

// borrower-state causes mark the loan, send no call, run no simulation and raise no stuck alert.
func TestBorrowerStateCauses_markTheLoan_noSimulation_noAlert(t *testing.T) {
	cases := map[loan.StatusKind]Kind{
		loan.StatusStopped:          KindStoppedByUser,
		loan.StatusApprovalsRemoved: KindNeedsYou,
		loan.StatusNotEnoughStock:   KindNeedsYou,
		loan.StatusAllowanceTooLow:  KindNeedsYou,
	}
	for cause, want := range cases {
		t.Run(string(cause), func(t *testing.T) {
			r := newRig(t)
			b := addr(13)
			r.f.under(b)
			br := r.f.borrower[b]
			br.Status = cause
			r.f.borrower[b] = br
			for range 6 {
				r.tick(40)
			}
			if r.k.Status(b).Kind != want {
				t.Errorf("status %+v, want %s", r.k.Status(b), want)
			}
			if r.f.previews+len(r.f.sims)+len(r.f.sent) != 0 || len(r.alerts.got) != 0 {
				t.Errorf("previews %d sims %d sent %d alerts %v", r.f.previews, len(r.f.sims), len(r.f.sent), r.alerts.got)
			}
			// The cause is gone: the keeper acts again.
			br.Status = loan.StatusOn
			r.f.borrower[b] = br
			r.tick(40)
			if len(r.f.sent) != 1 {
				t.Errorf("sent %d after the cause was gone", len(r.f.sent))
			}
		})
	}
}

func TestZeroTip_forATinyLoanWhoseTipIsUnderTheMinimumTip(t *testing.T) {
	r := newRig(t)
	b := addr(14)
	r.f.under(b)
	r.f.preview = func(_ common.Address, zero bool, _ *big.Int) (Plan, loan.SimResult) {
		tip := big.NewInt(8_000) // 0.008 USDC, under the 0.10 minimum tip
		if zero {
			tip = new(big.Int)
		}
		return Plan{Repay: usdc(4), Tip: tip}, loan.SimResult{OK: true}
	}
	r.tick(2)
	if len(r.f.sent) != 1 || !r.f.sent[0].zero || !r.f.sims[0].zero {
		t.Fatalf("sent %+v sims %+v, want a zero-tip call simulated and sent", r.f.sent, r.f.sims)
	}
}

func TestNormalLoan_asksForTheTip(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(15))
	r.tick(2)
	if len(r.f.sent) != 1 || r.f.sent[0].zero {
		t.Fatalf("sent %+v", r.f.sent)
	}
}

// R54: a restart scans from the deploy block; an event for a revoked rule removes the loan.
func TestRestart_scansFromTheDeployBlock_andRevokeRemovesTheLoan(t *testing.T) {
	r := newRig(t)
	a, b := addr(16), addr(17)
	r.f.under(a)
	r.f.under(b)
	r.f.events[50] = []RuleEvent{{Borrower: b, Revoked: true}}
	lb := r.f.loans[b]
	lb.Active = false // the main node's ruleOf says the rule is off: that, not the log, drops the loan
	r.f.loans[b] = lb
	r.tick(2)
	if r.f.scans[0][0] != r.f.deploy {
		t.Errorf("first scan from %d, want the deploy block %d", r.f.scans[0][0], r.f.deploy)
	}
	if got := r.k.Watched(); len(got) != 1 || got[0] != a {
		t.Errorf("watched %v, want only the loan that was not revoked", got)
	}
	r.tick(2)
	// The second scan starts ScanOverlap blocks below the cursor (a log a node indexes late is read), and no further down.
	if last, want := r.f.scans[len(r.f.scans)-1], r.f.scans[0][1]+1-r.k.set.ScanOverlap; last[0] != want {
		t.Errorf("second scan %v, want a start at %d: the overlap below the cursor", last, want)
	}
}

func TestRuleScan_isBoundedPerQuery(t *testing.T) {
	r := newRig(t)
	r.f.deploy = 1
	r.f.head.Number = 25_000
	r.k.set.ScanRange = 10_000
	r.tick(2)
	if len(r.f.scans) != 3 {
		t.Fatalf("scans %v, want 3 ranges", r.f.scans)
	}
}

// R19: nothing above the trigger.
func TestAboveTrigger_nothingIsSimulatedOrSent(t *testing.T) {
	r := newRig(t)
	b := addr(18)
	r.f.under(b)
	lr := r.f.loans[b]
	lr.HealthFactor = big.NewInt(1.30e18)
	r.f.loans[b] = lr
	r.tick(2)
	if r.f.previews+len(r.f.sims)+len(r.f.sent) != 0 {
		t.Error("acted on a loan above its trigger")
	}
}

// R19: nothing after revoke (the rule is no longer active).
func TestAfterRevoke_nothingIsSent_andTheLoanIsDropped(t *testing.T) {
	r := newRig(t)
	b := addr(19)
	r.f.under(b)
	lr := r.f.loans[b]
	lr.Active = false
	r.f.loans[b] = lr
	r.tick(2)
	if len(r.f.sent) != 0 || len(r.k.Watched()) != 0 {
		t.Errorf("sent %d watched %v", len(r.f.sent), r.k.Watched())
	}
}

// Two loans under the trigger in one block: one protect in flight per keeper account. The loan with the lowest health
// factor goes first; the other waits behind it and goes in the next cycle, with the next nonce. One batched read each block.
func TestTwoLoansInOneBlock_lowestHealthFactorFirst_theOtherWaitsBehind_thenGoes(t *testing.T) {
	r := newRig(t)
	a, b := addr(20), addr(21)
	r.f.under(a)
	r.f.under(b)
	lb := r.f.loans[b]
	lb.HealthFactor = big.NewInt(1.07e18) // lower than a (1.10)
	r.f.loans[b] = lb
	r.tick(2)
	if len(r.f.sent) != 1 || r.f.sent[0].b != b {
		t.Fatalf("sent %+v, want only the loan with the lowest health factor", r.f.sent)
	}
	waited := false
	for _, l := range r.logs {
		waited = waited || strings.Contains(l, "waits behind")
	}
	if !waited {
		t.Error("the loan that waits behind was not logged")
	}
	healed := r.f.loans[b]
	healed.HealthFactor = big.NewInt(1.30e18) // the first protect raised its loan
	r.f.loans[b] = healed
	r.tick(2)
	if len(r.f.sent) != 2 || r.f.sent[1].b != a {
		t.Fatalf("sent %+v, want the second loan in the next cycle", r.f.sent)
	}
	if r.f.nonceOf[common.BigToHash(big.NewInt(2))] != 1 {
		t.Errorf("the second protect did not take the next nonce")
	}
}

// A sent protect that reverts because the price recovered is not a failure; one that reverts with the price still low is.
func TestSentProtectReverts_priceRecovered_notCounted_otherwiseCounted(t *testing.T) {
	r := newRig(t)
	b := addr(22)
	r.f.under(b)
	r.f.receipt = Receipt{Success: false}
	r.tick(2)
	if s := r.k.Status(b); s.Failures != 1 {
		t.Fatalf("status %+v, want one failure for a race with the price still low", s)
	}
	// Now the price recovers between simulation and mining: re-reading the loan shows it above the trigger.
	r2 := newRig(t)
	r2.f.under(b)
	r2.f.receipt = Receipt{Success: false}
	r2.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		lr := r2.f.loans[b]
		lr.HealthFactor = big.NewInt(1.2e18)
		r2.f.loans[b] = lr
		return loan.SimResult{OK: true}
	}
	r2.tick(2)
	if s := r2.k.Status(b); s.Failures != 0 || s.Kind == KindStuck {
		t.Fatalf("status %+v, want no failure after the price recovered", s)
	}
}

// R20: down alert when the RPC cannot be reached; no heartbeat then; recovery is reported.
func TestRPCDown_alertAfterDownAfterTicks_noHeartbeat_thenRecovery(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(23))
	r.tick(2)
	if r.beats.n != 1 {
		t.Fatalf("heartbeats %d after a healthy cycle", r.beats.n)
	}
	r.f.headErr = errDown
	for range 4 {
		_ = r.k.Tick(context.Background())
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertRPCDown {
		t.Fatalf("alerts %+v, want one down alert", r.alerts.got)
	}
	if r.beats.n != 1 {
		t.Errorf("heartbeat during the outage: %d", r.beats.n)
	}
	r.f.headErr = nil
	r.tick(2)
	if len(r.alerts.got) != 2 || r.alerts.got[1].Kind != AlertRPCUp || r.beats.n != 2 {
		t.Errorf("alerts %+v beats %d", r.alerts.got, r.beats.n)
	}
}

func TestLowGas_oneAlertBelowTheLevel(t *testing.T) {
	r := newRig(t)
	r.f.balance = big.NewInt(1e15) // under the 0.01 ETH default level
	r.tick(2)
	r.tick(2)
	n := 0
	for _, a := range r.alerts.got {
		if a.Kind == AlertLowGas {
			n++
		}
	}
	if n != 1 {
		t.Errorf("low-gas alerts %d, want 1", n)
	}
}

// A frozen guarded stock: the guard's preview flags that the unsold rest goes to the borrower's wallet. The keeper
// still sends, and its decision line says where the rest goes; an unflagged plan says nothing about it.
func TestFrozenStock_previewFlag_isInTheDecisionLine_andTheKeeperStillSends(t *testing.T) {
	const line = "the guarded stock is frozen: the unsold rest goes to the borrower's wallet"
	for _, frozen := range []bool{true, false} {
		r := newRig(t)
		b := addr(41)
		r.f.under(b)
		r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
			return Plan{Repay: usdc(800), Tip: big.NewInt(800_000), RestToWallet: frozen}, loan.SimResult{OK: true}
		}
		r.tick(2)
		if len(r.f.sent) != 1 || r.f.sent[0].b != b {
			t.Fatalf("frozen %v: sent %+v, want one protect for the loan", frozen, r.f.sent)
		}
		said := false
		for _, l := range r.logs {
			said = said || (strings.Contains(l, line) && strings.Contains(l, b.Hex()))
		}
		if said != frozen {
			t.Errorf("frozen %v: flag line logged %v; logs %q", frozen, said, r.logs)
		}
	}
}

// The margin stays: the sent size is a CutPercents share of the bisected largest, and the first share that passes wins.
func TestCutPath_sentSizeIsACutPercentsShareOfTheBisectedLargest(t *testing.T) {
	r := newRig(t)
	b := addr(33)
	r.f.under(b)
	boundary := usdc(640)
	var largest *big.Int // the largest size the search saw pass, before the cut candidates
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		if largest == nil || max.Cmp(largest) > 0 {
			largest = new(big.Int).Set(max)
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if len(r.f.sent) != 1 || largest == nil {
		t.Fatalf("sent %+v largest %v", r.f.sent, largest)
	}
	want := new(big.Int).Div(new(big.Int).Mul(largest, big.NewInt(75)), big.NewInt(100))
	if r.f.sent[0].max.Cmp(want) != 0 {
		t.Fatalf("sent %s, want 75%% of the bisected largest %s = %s", r.f.sent[0].max, largest, want)
	}
}

// A slow node: when the search has run past its time budget it stops and sends the best passing share found so far.
func TestCutPath_timeBudgetStopsTheSearch_sendsTheBestPassingShare(t *testing.T) {
	r := newRig(t)
	r.k.set.SearchBudget = 40 * time.Millisecond
	b := addr(35)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(50_000_000)
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{Repay: usdc(50_000_000), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
	}
	boundary := usdc(30_000_000)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		time.Sleep(15 * time.Millisecond)
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	if n := len(r.f.sims); n >= 1+MaxSizeTries {
		t.Fatalf("%d simulations: the time budget did not stop the search", n)
	}
	if len(r.f.sent) != 1 || r.f.sent[0].max.Cmp(boundary) > 0 || r.f.sent[0].max.Sign() <= 0 {
		t.Fatalf("sent %+v, want a passing share", r.f.sent)
	}
}

// The time budget stops the search only once a size has passed: with none passing yet, the search goes on to its try bound.
func TestCutPath_timeBudgetDoesNotStopTheSearchBeforeAnySizePasses(t *testing.T) {
	r := newRig(t)
	r.k.set.SearchBudget = 40 * time.Millisecond
	b := addr(41)
	r.f.under(b)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(50_000_000)
	r.f.borrower[b] = br
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{Repay: usdc(50_000_000), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
	}
	boundary := usdc(100)
	r.f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		time.Sleep(15 * time.Millisecond)
		if max.Cmp(boundary) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	r.tick(2)
	t.Logf("sims %d sent %d", len(r.f.sims), len(r.f.sent))
	if len(r.f.sent) != 1 {
		t.Fatalf("sent %d calls after %d sims; want one: no passing size yet, so the budget must not stop the search", len(r.f.sent), len(r.f.sims))
	}
}
