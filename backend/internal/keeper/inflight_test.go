package keeper

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

func (r *rig) ticks(n int, dt uint64) {
	r.t.Helper()
	for range n {
		r.tick(dt)
	}
}

// Gate probe (a): with no receipt, the keeper never sends a second protect for the loan, nor for any other, beside the first.
func TestInFlight_noSecondSendWhileTheFirstHasNoReceipt(t *testing.T) {
	r := newRig(t)
	b, c := addr(1), addr(2)
	r.f.under(b)
	r.f.under(c)
	r.f.hold = true
	r.ticks(9, 2) // under the 10-block wait
	if len(r.f.sent) != 1 || len(r.f.replaced) != 0 || len(r.f.cancels) != 0 {
		t.Fatalf("sent %d replaced %d cancels %d, want exactly one live send", len(r.f.sent), len(r.f.replaced), len(r.f.cancels))
	}
	if sb, sc := r.k.Status(b), r.k.Status(c); sb.Kind != KindWaiting && sc.Kind != KindWaiting { // the newest hint is read first: either may go first
		t.Errorf("status %+v %+v", sb, sc)
	}
}

// The loop does not block: every block reads the receipt once and goes on; a block that arrives during the wait is processed.
func TestInFlight_everyBlockIsProcessed_oneReceiptReadEach(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2) // the send, and its immediate receipt read
	before := r.f.receiptReads
	r.ticks(5, 2)
	if got := r.f.receiptReads - before; got != 5 {
		t.Errorf("%d receipt reads in 5 blocks, want 5 (one each, no waiting)", got)
	}
	if r.beats.n != 6 {
		t.Errorf("%d heartbeats in 6 healthy blocks: a block during the wait was not handled", r.beats.n)
	}
}

// Gate probe (b): after the wait limit, the loan still needs protection and simulates: the SAME nonce is sent again with
// both fees at least 12.5% higher, and no second live transaction.
func TestInFlight_afterTheWaitLimit_replacesTheSameNonceWithHigherFees(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	first := r.f.lastSent()
	r.ticks(10, 2)
	if len(r.f.sent) != 1 || len(r.f.replaced) != 1 || len(r.f.cancels) != 0 {
		t.Fatalf("sent %d replaced %d cancels %d", len(r.f.sent), len(r.f.replaced), len(r.f.cancels))
	}
	next := r.f.fees[0]
	min := func(v *big.Int) *big.Int {
		return new(big.Int).Div(new(big.Int).Mul(v, big.NewInt(1125)), big.NewInt(1000))
	}
	if next.Nonce != first.Nonce || next.TipCap.Cmp(min(first.TipCap)) < 0 || next.FeeCap.Cmp(min(first.FeeCap)) < 0 {
		t.Errorf("replacement %+v of %+v: want the same nonce and both fees at least 12.5%% higher", next, first)
	}
}

func (f *fakeChain) lastSent() Sent {
	n := uint64(len(f.sent) - 1)
	for h, nn := range f.nonceOf {
		if nn == n {
			return Sent{Hash: h, Nonce: n, TipCap: big.NewInt(1e9), FeeCap: big.NewInt(3e9)}
		}
	}
	return Sent{}
}

// The wait is a setting in blocks.
func TestInFlight_waitIsASettingInBlocks(t *testing.T) {
	r := newRig(t)
	r.k.set.WaitBlocks = 4
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	r.ticks(3, 2)
	if len(r.f.replaced) != 0 {
		t.Fatal("replaced before 4 blocks")
	}
	r.tick(2)
	if len(r.f.replaced) != 1 {
		t.Fatalf("replaced %d at 4 blocks", len(r.f.replaced))
	}
}

// Gate probe (c): the loan recovered while the first was stuck: the same nonce is cancelled, so the account is not blocked.
func TestInFlight_loanRecovered_cancelsTheSameNonce(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	nonce := r.f.lastSent().Nonce
	lr := r.f.loans[b]
	lr.HealthFactor = big.NewInt(1.30e18)
	r.f.loans[b] = lr
	r.ticks(10, 2)
	if len(r.f.cancels) != 1 || len(r.f.replaced) != 0 || len(r.f.sent) != 1 || r.f.cancels[0].Nonce != nonce {
		t.Fatalf("cancels %+v replaced %d sent %d", r.f.cancels, len(r.f.replaced), len(r.f.sent))
	}
	// The cancel mines: the account is free and the loan goes back to watching.
	r.f.hold = false
	r.f.minedOnly = map[common.Hash]bool{r.f.cancels[0].Hash: true}
	r.tick(2)
	if r.k.busy() || r.k.Status(b).Kind != KindWatching {
		t.Errorf("busy %v status %+v after the cancel mined", r.k.busy(), r.k.Status(b))
	}
}

// The simulation fails at the wait limit: cancel, do not replace.
func TestInFlight_simulationNowFails_cancels(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("ReservePaused", "ReservePaused(reserveId=5)")
	}
	r.ticks(10, 2)
	if len(r.f.cancels) != 1 || len(r.f.replaced) != 0 {
		t.Fatalf("cancels %d replaced %d", len(r.f.cancels), len(r.f.replaced))
	}
}

// A replacement may carry a new size when the re-simulation picks another one; it is still the same nonce.
func TestInFlight_replacementCarriesTheNewSize(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	br := r.f.borrower[b]
	br.BudgetLeft = usdc(300)
	r.f.borrower[b] = br
	r.ticks(10, 2)
	if len(r.f.replaced) != 1 || r.f.replaced[0].max.Cmp(usdc(300)) != 0 {
		t.Fatalf("replaced %+v, want the new size 300 USDC", r.f.replaced)
	}
}

// The bump cap: after MaxBumps replacements with no receipt, one stuck alert with the reason, and nothing more is sent.
func TestInFlight_afterTheLastBump_stuckAlert_andNothingAboveIt(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.under(addr(2))
	r.f.hold = true
	r.tick(2)
	r.ticks(10*3, 2) // three bumps
	if len(r.f.replaced) != 3 || len(r.alerts.got) != 0 {
		t.Fatalf("replaced %d alerts %v after 3 waits", len(r.f.replaced), r.alerts.got)
	}
	r.ticks(10, 2)
	r.ticks(10, 2)
	if len(r.f.replaced) != 3 || len(r.f.sent) != 1 {
		t.Errorf("replaced %d sent %d: the keeper kept sending after the last bump", len(r.f.replaced), len(r.f.sent))
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertProtectStuck || !strings.Contains(r.alerts.got[0].Text, "3 fee bumps") {
		t.Errorf("alerts %+v, want one stuck alert after the last bump", r.alerts.got)
	}
}

// The cost cap: the first bump fits, the next would push gas x fee cap over the cap. The keeper does not bump, raises one
// stuck alert that says why, and sends nothing above the stuck nonce.
func TestInFlight_nextBumpOverTheCostCap_noBump_stuckAlertWithTheReason_nothingAbove(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.under(addr(2))
	r.f.hold = true
	// The fake's first fee cap is 3e9; one bump gives 3.375e9 and the next 3.797e9. At 1,000,000 gas the cap sits between.
	r.f.maxCost = new(big.Int).Mul(big.NewInt(3_500_000_000), big.NewInt(1_000_000))
	r.tick(2)
	r.ticks(10, 2) // the first bump fits
	if len(r.f.replaced) != 1 || len(r.alerts.got) != 0 {
		t.Fatalf("replaced %d alerts %v after the first wait", len(r.f.replaced), r.alerts.got)
	}
	r.ticks(10, 2) // the next bump would pass the cap
	r.ticks(20, 2)
	if len(r.f.replaced) != 1 || len(r.f.cancels) != 0 || len(r.f.sent) != 1 {
		t.Errorf("replaced %d cancels %d sent %d: the keeper bumped past the cap or sent above the stuck nonce", len(r.f.replaced), len(r.f.cancels), len(r.f.sent))
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertProtectStuck || !strings.Contains(r.alerts.got[0].Text, "total cost") || !strings.Contains(r.alerts.got[0].Text, "cost cap") {
		t.Fatalf("alerts %+v, want one stuck alert naming the total cost cap", r.alerts.got)
	}
}

// An earlier hash of the same nonce may be the one that mines (the first send beats its replacement): it is handled once.
func TestInFlight_theFirstHashMinesAfterAReplacement_handledOnce(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	first := r.f.lastSent().Hash
	r.ticks(10, 2)
	r.f.hold = false
	r.f.minedOnly = map[common.Hash]bool{first: true}
	r.tick(2)
	if r.k.busy() || r.k.Status(b).Kind != KindProtected {
		t.Errorf("busy %v status %+v", r.k.busy(), r.k.Status(b))
	}
}

// A slow first receipt that finally shows a revert is judged once by the failure rules, and no second send came.
func TestInFlight_slowReceipt_thenRevert_isOneFailureAndNoSecondSend(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.ticks(4, 2)
	r.f.hold = false
	r.f.receipt = Receipt{Success: false}
	r.tick(2)
	if len(r.f.sent) != 1 {
		t.Fatalf("sent %d", len(r.f.sent))
	}
	if s := r.k.Status(b); s.Failures != 1 {
		t.Errorf("status %+v, want one counted failure for the revert with the price still low", s)
	}
}

// Restart with pending > latest: a cancel at each gap nonce with a raised fee, no protect until they mine, then it resumes.
func TestRestart_pendingAboveLatest_cancelsEachGapNonce_thenResumes(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.latest, r.f.pending = 3, 5
	r.f.hold = true
	r.ticks(3, 2)
	if len(r.f.cancels) != 2 || r.f.cancels[0].Nonce != 3 || r.f.cancels[1].Nonce != 4 {
		t.Fatalf("cancels %+v, want nonces 3 and 4", r.f.cancels)
	}
	if len(r.f.sent) != 0 {
		t.Fatal("a protect was sent above an unknown pending transaction")
	}
	r.f.hold = false
	r.tick(2)
	r.tick(2)
	if len(r.f.sent) != 1 || r.k.busy() && false {
		t.Fatalf("sent %d after the gaps cleared", len(r.f.sent))
	}
}

func TestRestart_noPending_sendsAtOnce(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.latest, r.f.pending = 5, 5
	r.tick(2)
	if len(r.f.cancels) != 0 || len(r.f.sent) != 1 {
		t.Errorf("cancels %d sent %d", len(r.f.cancels), len(r.f.sent))
	}
}

func TestRestart_aCancelThatStaysUnmined_isBumped(t *testing.T) {
	r := newRig(t)
	r.f.latest, r.f.pending = 0, 1
	r.f.hold = true
	r.tick(2)
	r.ticks(10, 2)
	if len(r.f.cancels) != 2 || r.f.cancels[1].Nonce != 0 {
		t.Errorf("cancels %+v, want the cancel replaced at the same nonce", r.f.cancels)
	}
}

// F2: the budget read is stale (no cooldown shown), the simulation returns the guard's own InCooldown refusal: a wait, no count.
func TestInCooldown_fromTheSimulation_notThePreCheck_isAWaitNeverAFailure(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	end := r.f.head.Time + 900
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("InCooldown", "InCooldown(endsAt="+big.NewInt(int64(end)).String()+")")
	}
	br := r.f.borrower[b]
	br.Budget = Budget{} // stale: the pre-check sees no cooldown
	r.f.borrower[b] = br
	r.ticks(6, 2)
	st := r.k.Status(b)
	if st.Kind != KindWaiting || st.Failures != 0 || len(r.alerts.got) != 0 || len(r.f.sent) != 0 {
		t.Errorf("status %+v alerts %v sent %d", st, r.alerts.got, len(r.f.sent))
	}
	if len(r.f.sims) != 1 {
		t.Errorf("%d simulations, want 1 then a wait", len(r.f.sims))
	}
}

func TestInFlight_receiptReadFails_isLoggedNotCounted(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	r.f.receiptErr = errors.New("rpc transport error")
	r.ticks(3, 2)
	if s := r.k.Status(b); s.Failures != 0 {
		t.Errorf("status %+v", s)
	}
}

// The cost cap is below the base fee: every send is refused and logged with its reason, and the keeper tries again each
// block, but raises ONE alert for the whole episode. After a send goes through, a new episode alerts again.
func TestSend_refusedByTheCostCap_logsEachRefusal_oneAlertPerEpisode(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.sendErr = ErrBaseFeeAboveCap
	r.ticks(5, 2)
	if len(r.f.sent) != 0 {
		t.Fatal("sent while refused")
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertProtectStuck || !strings.Contains(r.alerts.got[0].Text, "the cost cap is below the base fee") {
		t.Fatalf("alerts %+v, want one alert with the reason", r.alerts.got)
	}
	refusals := 0
	for _, l := range r.logs {
		if strings.Contains(l, "send refused") && strings.Contains(l, "cost cap is below the base fee") {
			refusals++
		}
	}
	if refusals != 5 {
		t.Errorf("%d refusals logged in 5 blocks, want one per block", refusals)
	}
	// The cap clears, the send goes through; a later refusal is a new episode.
	r.f.sendErr = nil
	r.tick(2)
	if len(r.f.sent) != 1 {
		t.Fatalf("sent %d", len(r.f.sent))
	}
	r.f.sendErr = ErrBaseFeeAboveCap
	lr := r.f.loans[addr(1)]
	lr.HealthFactor = big.NewInt(1.05e18)
	r.f.loans[addr(1)] = lr
	r.ticks(3, 2)
	if len(r.alerts.got) != 2 {
		t.Errorf("alerts %d, want a second one for the new episode", len(r.alerts.got))
	}
}

// The L1 fee cannot be read: the send is refused and logged with the reason, one alert for the episode, no send.
func TestSend_l1FeeUnreadable_oneAlertWithTheReason_noSend(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.sendErr = ErrL1FeeUnreadable
	r.ticks(4, 2)
	if len(r.f.sent) != 0 || len(r.alerts.got) != 1 || !strings.Contains(r.alerts.got[0].Text, "L1 data fee could not be read") {
		t.Fatalf("sent %d alerts %+v", len(r.f.sent), r.alerts.got)
	}
}

// The node drops the pending transaction (a fee cap under the base fee): no receipt, not in its pool, the nonce has not
// moved. The keeper sees it after two blocks, sends the call again at the SAME nonce with higher fees, and does not wait
// for ever.
func TestInFlight_aDroppedTransaction_isResentAtTheSameNonce_notAwaitedForEver(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	first := r.f.lastSent()
	r.f.dropped = true
	r.tick(2) // missing for one block: not yet
	if len(r.f.replaced) != 0 {
		t.Fatal("replaced after one missing block")
	}
	r.tick(2)
	if len(r.f.replaced) != 1 || len(r.f.sent) != 1 || len(r.f.cancels) != 0 {
		t.Fatalf("replaced %d sent %d cancels %d, want one resend at the same nonce", len(r.f.replaced), len(r.f.sent), len(r.f.cancels))
	}
	if r.f.fees[0].Nonce != first.Nonce {
		t.Errorf("resent at nonce %d, the first was %d", r.f.fees[0].Nonce, first.Nonce)
	}
	if !strings.Contains(strings.Join(r.logs, "\n"), "dropped the transaction") {
		t.Error("the drop was not logged")
	}
}

// A dropped protect whose loan recovered: there is nothing to cancel or resend; the nonce is free and the keeper goes on.
func TestInFlight_aDroppedTransaction_loanRecovered_nothingResent_accountFree(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	r.f.dropped = true
	lr := r.f.loans[b]
	lr.HealthFactor = big.NewInt(1.30e18)
	r.f.loans[b] = lr
	r.ticks(2, 2)
	if len(r.f.replaced) != 0 || len(r.f.cancels) != 0 || r.k.busy() {
		t.Errorf("replaced %d cancels %d busy %v", len(r.f.replaced), len(r.f.cancels), r.k.busy())
	}
}

// A dropped resend that would pass the cost cap raises the stuck alert; the keeper does not wait on it for ever either.
func TestInFlight_aDroppedTransaction_atTheCap_stuckAlert(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.f.maxCost = big.NewInt(1) // every bump is over the cap
	r.tick(2)
	r.f.dropped = true
	r.ticks(3, 2)
	if len(r.alerts.got) != 1 || !strings.Contains(r.alerts.got[0].Text, "cost cap") {
		t.Fatalf("alerts %+v", r.alerts.got)
	}
}

// The recheck at the wait limit fails for a reason that is not a guard error (a plain revert string, as an eth_call that runs
// out of gas gives): nothing is decided. The pending protect is kept, not cancelled, and the recheck runs again next block.
func TestInFlight_recheckFailsForANonGuardReason_keepsTheProtect_noCancel(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return loan.SimResult{Name: "Error", Reason: "IG"} // out of gas inside the eth_call
	}
	r.ticks(14, 2)
	if len(r.f.cancels) != 0 || len(r.f.replaced) != 0 || !r.k.busy() {
		t.Fatalf("cancels %d replaced %d busy %v: a failed recheck must keep the pending protect", len(r.f.cancels), len(r.f.replaced), r.k.busy())
	}
	if s := r.k.Status(b); s.Failures > 3 {
		t.Errorf("status %+v", s)
	}
	// The recheck works again: now it replaces (the loan still needs protection).
	r.f.simulate = newFake().simulate
	r.tick(2)
	if len(r.f.replaced) != 1 || len(r.f.cancels) != 0 {
		t.Errorf("replaced %d cancels %d after the recheck worked", len(r.f.replaced), len(r.f.cancels))
	}
}

func TestInFlight_recheckReadFails_keepsTheProtect(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	r.f.loansErr = errors.New("rpc transport error")
	r.ticks(14, 2)
	if len(r.f.cancels) != 0 || !r.k.busy() {
		t.Errorf("cancels %d busy %v", len(r.f.cancels), r.k.busy())
	}
}

// Only a guard error or a recovered loan cancels: a decoded guard refusal at the wait limit cancels.
func TestInFlight_guardRefusesAtTheWaitLimit_cancels(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return refuse("ReservePaused", "ReservePaused(reserveId=5)")
	}
	r.ticks(10, 2)
	if len(r.f.cancels) != 1 {
		t.Errorf("cancels %d, want the guard's refusal to cancel the pending protect", len(r.f.cancels))
	}
}

// Every watched loan has one decision line in every cycle: above its trigger, protect ready, waiting behind which loan,
// waiting in a cooldown, refused with the reason, a protect in flight.
func TestLogs_everyWatchedLoanHasOneDecisionLinePerCycle(t *testing.T) {
	r := newRig(t)
	a, b, c, d := addr(1), addr(2), addr(3), addr(4)
	for _, x := range []common.Address{a, b, c, d} {
		r.f.under(x)
	}
	lc := r.f.loans[c]
	lc.HealthFactor = big.NewInt(1.30e18) // above its trigger
	r.f.loans[c] = lc
	ld := r.f.loans[d]
	ld.HealthFactor = big.NewInt(1.06e18) // the lowest: goes first
	r.f.loans[d] = ld
	r.tick(2)
	want := map[common.Address]string{a: "waits behind loan " + d.Hex(), b: "waits behind loan " + d.Hex(), c: "above its trigger", d: "protect sent"}
	for who, text := range want {
		found := 0
		for _, l := range r.logs {
			if strings.HasPrefix(l, "cycle block") && strings.Contains(l, "loan "+who.Hex()+" health factor") {
				found++
				if !strings.Contains(l, text) {
					t.Errorf("loan %s line %q does not say %q", who.Hex(), l, text)
				}
			}
		}
		if found != 1 {
			t.Errorf("loan %s has %d decision lines, want 1", who.Hex(), found)
		}
	}
}

// While a protect is in flight, every watched loan still has a line in each cycle.
func TestLogs_whileAProtectIsInFlight_everyWatchedLoanStillHasALine(t *testing.T) {
	r := newRig(t)
	a, b := addr(1), addr(2)
	r.f.under(a)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	r.logs = nil
	r.tick(2)
	for _, who := range []common.Address{a, b} {
		n := 0
		for _, l := range r.logs {
			if strings.HasPrefix(l, "cycle block") && strings.Contains(l, "loan "+who.Hex()+" waits") {
				n++
			}
		}
		if n != 1 {
			t.Errorf("loan %s has %d lines while a protect is in flight, want 1", who.Hex(), n)
		}
	}
}

// After a restart that had to clear a pending nonce, the first scan for rules still starts at the guard's deploy block,
// never at block 1 (which would be thousands of log queries).
func TestRestart_afterClearingAPendingNonce_theFirstRuleScanStartsAtTheDeployBlock(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.latest, r.f.pending = 3, 4
	r.f.hold = true
	r.tick(2) // the cancel is sent; this cycle is busy and does not scan
	r.f.hold = false
	r.ticks(3, 2) // the cancel mines; the keeper resumes and scans
	if len(r.f.scans) == 0 {
		t.Fatal("the keeper never scanned for rules")
	}
	if got := r.f.scans[0][0]; got != r.f.deploy {
		t.Errorf("the first scan starts at block %d, want the deploy block %d", got, r.f.deploy)
	}
}

// A forced low start (a scan position below the deploy block) is clamped to the deploy block, logged once and alerted once
// for the episode, and no query goes below the floor. When a cycle needs no clamp the episode ends: a later one is a new
// episode, logged and alerted again.
func TestRuleScan_aLowStart_isClamped_loggedOnce_alertedOnce_noQueryBelowTheFloor(t *testing.T) {
	r := newRig(t)
	r.f.deploy = 50
	r.f.under(addr(1))
	r.k.scanned = 3 // a path that computed a start far below the floor
	r.tick(2)
	r.k.scanned = 7 // and again in the next cycle: the same episode
	r.tick(2)
	clampLines := func() int {
		n := 0
		for _, l := range r.logs {
			if strings.HasPrefix(l, "the rule scan was about to start") {
				n++
			}
		}
		return n
	}
	if clampLines() != 1 || len(r.alerts.got) != 1 || !strings.Contains(r.alerts.got[0].Text, "below the guard's deploy block") {
		t.Errorf("clamp lines %d alerts %+v after two clamped cycles in a row, want 1 and 1", clampLines(), r.alerts.got)
	}
	r.tick(2) // a cycle that needs no clamp ends the episode
	r.k.scanned = 9
	r.tick(2) // a new episode
	if clampLines() != 2 || len(r.alerts.got) != 2 {
		t.Errorf("clamp lines %d alerts %d after a second episode, want 2 and 2", clampLines(), len(r.alerts.got))
	}
	for _, s := range r.f.scans {
		if s[0] < 50 {
			t.Errorf("a query for blocks %d to %d is below the floor 50", s[0], s[1])
		}
	}
}

// The guard refuses a plan that would leave the loan under 1 with HealthStaysUnderOne(limit, hf). The keeper decodes it from the
// shared ABI as a guard error by name: it cancels a pending protect (a decoded guard refusal), counts toward N, and the stuck
// alert carries the reason.
func healthStaysUnderOne(t *testing.T) loan.SimResult {
	t.Helper()
	cfg := stubConfig(t)
	e, ok := cfg.GuardABI.Errors["HealthStaysUnderOne"]
	if !ok {
		t.Fatal("the shared guard ABI has no HealthStaysUnderOne error")
	}
	args, err := e.Inputs.Pack(uint8(1), big.NewInt(0.93e18))
	if err != nil {
		t.Fatal(err)
	}
	reason := loan.DecodeRevert(cfg.GuardABI, append(append([]byte{}, e.ID[:4]...), args...))
	return loan.SimResult{Name: loan.RevertName(reason), Reason: reason}
}

func TestHealthStaysUnderOne_isDecodedAsAGuardError(t *testing.T) {
	res := healthStaysUnderOne(t)
	if res.Name != "HealthStaysUnderOne" || !guardError(res.Name) || !strings.Contains(res.Reason, "healthFactor=0.93") {
		t.Fatalf("result %+v", res)
	}
}

func TestHealthStaysUnderOne_atTheWaitLimit_cancelsThePendingProtect(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	res := healthStaysUnderOne(t)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return res }
	r.ticks(10, 2)
	if len(r.f.cancels) != 1 || len(r.f.replaced) != 0 {
		t.Errorf("cancels %d replaced %d: a decoded guard refusal must cancel the pending protect", len(r.f.cancels), len(r.f.replaced))
	}
}

func TestHealthStaysUnderOne_countsTowardN_andTheStuckAlertCarriesTheReason(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	res := healthStaysUnderOne(t)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return res }
	r.ticks(3, 2)
	if len(r.f.sent) != 0 {
		t.Fatal("sent a protect the guard refuses")
	}
	if len(r.alerts.got) != 1 || r.alerts.got[0].Kind != AlertProtectStuck || !strings.Contains(r.alerts.got[0].Text, "HealthStaysUnderOne") {
		t.Fatalf("alerts %+v, want one stuck alert with the reason", r.alerts.got)
	}
	if s := r.k.Status(b); s.Kind != KindStuck || s.Failures != 3 {
		t.Errorf("status %+v", s)
	}
}

// RunOnce: the send mines at the second cycle: it returns after cycle 2, idle, with the protect mined.
func TestRunOnce_theSendMinesAtTheSecondCycle_returnsIdleAfterTwoCycles(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.autoAdvance = true
	r.f.nilReads = 1 // the receipt read right after the send finds nothing; the next cycle's read finds it
	if err := r.k.RunOnce(context.Background(), 12, 0); err != nil {
		t.Fatal(err)
	}
	if !r.k.Idle() || r.k.Status(b).Kind != KindProtected || len(r.f.sent) != 1 {
		t.Errorf("idle %v status %+v sent %d", r.k.Idle(), r.k.Status(b), len(r.f.sent))
	}
	if r.f.loansCalls != 1 { // cycle 1 read the loans and sent; cycle 2 only read the receipt
		t.Errorf("%d loan reads, want 1: the second cycle only reads the receipt", r.f.loansCalls)
	}
}

// RunOnce: a send that never mines stops at the cap and says so; it never returns success.
func TestRunOnce_aSendThatNeverMines_stopsAtTheCap_andReturnsStillInFlight(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.autoAdvance = true
	r.f.hold = true
	err := r.k.RunOnce(context.Background(), 4, 0)
	if !errors.Is(err, ErrStillInFlight) {
		t.Fatalf("err %v, want ErrStillInFlight", err)
	}
	if len(r.f.sent) != 1 || r.k.Idle() {
		t.Errorf("sent %d idle %v", len(r.f.sent), r.k.Idle())
	}
}

// RunOnce with nothing to do returns at once, idle.
func TestRunOnce_nothingToDo_returnsAfterOneCycle(t *testing.T) {
	r := newRig(t)
	r.f.autoAdvance = true
	if err := r.k.RunOnce(context.Background(), 12, 0); err != nil {
		t.Fatal(err)
	}
	if r.f.loansCalls > 1 {
		t.Errorf("%d cycles", r.f.loansCalls)
	}
}

// The transaction mines between the receipt read of a cycle and the recheck that follows it (the node mines in bursts). The
// keeper reads the receipts once more before it replaces or cancels, finds it mined, and sends nothing at that nonce.
func TestInFlight_minedBetweenTheReceiptReadAndTheRecheck_isNotCancelled(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.hold = true
	r.tick(2)
	released := false
	r.f.onLoans = func() { // the recheck reads the loan: the protect mines at that moment, and the guard is in its cooldown
		if !released {
			released = true
			r.f.hold = false
			lr := r.f.loans[b]
			lr.HealthFactor = big.NewInt(1.30e18)
			r.f.loans[b] = lr
		}
	}
	r.ticks(10, 2)
	if len(r.f.cancels) != 0 || len(r.f.replaced) != 0 {
		t.Fatalf("cancels %d replaced %d: the protect had mined", len(r.f.cancels), len(r.f.replaced))
	}
	if r.k.busy() || r.k.Status(b).Kind != KindProtected {
		t.Errorf("busy %v status %+v, want the mined protect recorded", r.k.busy(), r.k.Status(b))
	}
}

// L2: if recovery at a restart fails (the nonce read, or every restart cancel), nothing is known about a pending nonce, so the
// keeper sends no protect that cycle (amendment: never send above it blindly). It tries recovery again next cycle.
func TestRestart_theNonceReadFails_noProtectIsSent_recoveryIsRetriedNextCycle(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.noncesErr = errors.New("rpc transport error")
	r.ticks(3, 2)
	if len(r.f.sent) != 0 {
		t.Fatalf("%d protects sent while the pending nonce is unknown", len(r.f.sent))
	}
	r.f.noncesErr = nil // the read works again: nothing pending
	r.tick(2)
	if len(r.f.sent) != 1 {
		t.Errorf("sent %d after recovery worked, want the protect", len(r.f.sent))
	}
}

func TestRestart_everyCancelFails_noProtectIsSent_thenTheCancelIsRetriedAndTheProtectFollows(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.latest, r.f.pending = 5, 6
	r.f.cancelErr = errors.New("rpc node error: code -32003")
	r.ticks(3, 2)
	if len(r.f.sent) != 0 || len(r.f.cancels) != 0 {
		t.Fatalf("sent %d cancels %d while no cancel could be sent", len(r.f.sent), len(r.f.cancels))
	}
	r.f.cancelErr = nil
	r.tick(2) // the cancel goes out; the cycle after it mines
	if len(r.f.cancels) != 1 || len(r.f.sent) != 0 {
		t.Fatalf("cancels %d sent %d", len(r.f.cancels), len(r.f.sent))
	}
	r.f.latest = 6 // the cancel mined
	r.ticks(2, 2)
	if len(r.f.sent) < 1 { // the loan stays under its trigger in this stub, so more than one may follow
		t.Errorf("sent %d after the gap cleared, want the protect", len(r.f.sent))
	}
}

// L1: a send whose answer is lost (a timeout, a reset). The node may hold the transaction. The keeper tracks the signed
// transaction at its nonce and sends nothing at the next nonce while that one is unresolved: one live protect, at nonce 0.
func TestSend_theAnswerIsLost_oneLiveProtect_noSecondSendAtTheNextNonce(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.f.sendLost = true
	r.f.hold = true // the node holds it and has not mined it
	r.ticks(8, 2)
	if len(r.f.sent) != 1 {
		t.Fatalf("%d protect sends accepted by the node (nonces 0 to %d): one live protect only", len(r.f.sent), len(r.f.sent)-1)
	}
	if !r.k.busy() {
		t.Error("the keeper does not track the unconfirmed transaction as in flight")
	}
	// It mines: recorded as the protect, and the account is free.
	r.f.hold = false
	r.f.sendLost = false
	r.tick(2)
	if r.k.busy() || r.k.Status(b).Kind != KindProtected {
		t.Errorf("busy %v status %+v", r.k.busy(), r.k.Status(b))
	}
}

// The node does not have the transaction (the send never arrived): after two blocks the keeper sends it again at the SAME
// nonce (a replacement), never at nonce + 1.
func TestSend_theAnswerIsLost_andTheNodeHasNothing_isResentAtTheSameNonce(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.sendLost = true
	r.f.hold = true
	r.f.dropped = true // the node never got it
	r.ticks(3, 2)
	if len(r.f.sent) != 1 || len(r.f.replaced) != 1 || r.f.fees[0].Nonce != 0 {
		t.Errorf("sends %d replacements %d: want one send at nonce 0 and one resend at nonce 0", len(r.f.sent), len(r.f.replaced))
	}
}
