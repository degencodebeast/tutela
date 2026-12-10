package keeper

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

type stuckChain struct {
	*fakeChain
	repErr  error
	repSent bool
}

func (f *stuckChain) Replace(c context.Context, p Sent, b common.Address, z bool, m *big.Int) (Sent, error) {
	if f.repErr != nil {
		if f.repSent {
			s := f.newSent(p.Nonce, &p)
			return s, &UnconfirmedSend{Sent: s, Err: f.repErr}
		}
		return Sent{}, f.repErr
	}
	return f.fakeChain.Replace(c, p, b, z, m)
}

func stuckRig(al Alerter) (*stuckChain, *Keeper, *recBeats, func(int)) {
	f := &stuckChain{fakeChain: newFake()}
	set := DefaultSettings()
	set.HeartbeatEvery, set.ScanEvery, set.IdleEvery = 0, 0, 0
	be := &recBeats{}
	k := New(f, set, al, be, nil)
	clock := time.Unix(20_000_000, 0)
	k.now = func() time.Time { return clock }
	return f, k, be, func(n int) {
		for range n {
			clock = clock.Add(time.Second)
			f.head.Number += 5
			f.head.Time++
			_ = k.Tick(context.Background())
		}
	}
}

func stuckAlerts(al *recAlerts) int {
	n := 0
	for _, a := range al.got {
		if a.Kind == AlertProtectStuck {
			n++
		}
	}
	return n
}

// H(a): an in-flight protect with no result for 90 s of block time is one alert and no heartbeat, on every path out of advance().
func TestStuckInFlight_receiptReadsFail_isLoudAt90s(t *testing.T) {
	al := &recAlerts{}
	f, _, be, run := stuckRig(al)
	f.under(addr(1))
	f.under(addr(2))
	f.hold = true
	run(2)
	f.receiptErr = errors.New("429")
	run(100)
	b := be.n
	run(100)
	if stuckAlerts(al) != 1 || be.n != b {
		t.Errorf("alerts %d, heartbeats %d -> %d after a protect in flight for over 90 s", stuckAlerts(al), b, be.n)
	}
}

func TestStuckInFlight_everyReplaceRefused_isLoudAt90s(t *testing.T) {
	for _, dropped := range []bool{true, false} {
		for _, unconf := range []bool{false, true} {
			al := &recAlerts{}
			f, _, be, run := stuckRig(al)
			f.under(addr(1))
			f.under(addr(2))
			f.hold = true
			run(2)
			f.dropped, f.repErr, f.repSent = dropped, errors.New("nonce too low"), unconf
			run(150)
			b := be.n
			run(100)
			if stuckAlerts(al) < 1 || be.n != b {
				t.Errorf("dropped %v unconfirmed %v: alerts %d, heartbeats %d -> %d", dropped, unconf, stuckAlerts(al), b, be.n)
			}
		}
	}
}

// H(b): a stuck protect is cleared only when the nonce is used, every hash is cleanly not found, from one node, over 2 looks and 60 s.
func TestStuckInFlight_clearedOnlyWhenAllHold(t *testing.T) {
	al := &recAlerts{}
	f, k, _, run := stuckRig(al)
	f.under(addr(1))
	f.under(addr(2))
	f.hold = true
	f.dropped = false
	run(2)
	f.repErr = errors.New("nonce too low")
	run(100) // stuck: 90 s in flight
	// An error is never a clear.
	f.clearedErr = errors.New("timeout")
	f.cleared = true
	run(120)
	if _, in := k.Inflight(); !in {
		t.Fatal("cleared on an error")
	}
	f.clearedErr = nil
	f.cleared = false
	run(120)
	if _, in := k.Inflight(); !in {
		t.Fatal("cleared with the nonce not used")
	}
	f.cleared = true
	run(30) // under 60 s of looks
	if _, in := k.Inflight(); !in {
		t.Fatal("cleared before 60 s")
	}
	sentBefore := len(f.sent)
	f.repErr = nil
	run(70)
	if _, in := k.Inflight(); in && len(f.sent) == sentBefore {
		t.Error("still in flight after the nonce was used for over 60 s")
	}
	if len(f.sent) <= sentBefore {
		t.Errorf("no new protect after the clear (sent %d -> %d)", sentBefore, len(f.sent))
	}
}

// M1: a webhook that fails is tried again; a hung one costs at most a few seconds.
func TestAlert_failedDelivery_isRetried(t *testing.T) {
	al := &fAlertsFail{failFirst: 1}
	f, k, _, run := stuckRig(al)
	f.under(addr(1))
	f.previewErr = errors.New("x")
	run(150)
	_ = k
	if al.delivered < 1 {
		t.Errorf("tries %d delivered %d: a failed webhook was never retried", al.tries, al.delivered)
	}
}

type fAlertsFail struct {
	failFirst, tries, delivered int
}

func (a *fAlertsFail) Alert(context.Context, Alert) error {
	a.tries++
	if a.tries <= a.failFirst {
		return errors.New("webhook 429")
	}
	a.delivered++
	return nil
}

type hungAlerts struct{}

func (hungAlerts) Alert(ctx context.Context, _ Alert) error { <-ctx.Done(); return ctx.Err() }

func TestAlert_aHungWebhook_costsAtMostFewSeconds(t *testing.T) {
	k := New(newFake(), DefaultSettings(), hungAlerts{}, nil, nil)
	start := time.Now()
	k.alert(context.Background(), Alert{Kind: AlertProtectStuck, Text: "x"})
	if took := time.Since(start); took > 4*time.Second {
		t.Errorf("one alert took %s", took)
	}
}

// protect-stuck alerts are limited in all, so many odd loans cannot flood.
func TestAlert_protectStuck_isBoundedPer10Minutes(t *testing.T) {
	al := &recAlerts{}
	f, _, _, run := stuckRig(al)
	f.previewErr = errors.New("x")
	for i := 0; i < 30; i++ {
		f.under(addr(byte(i + 1)))
	}
	run(200)
	if n := stuckAlerts(al); n > 5 || n == 0 {
		t.Errorf("%d protect-stuck alerts for 30 odd loans in 200 s, want 1 to 5", n)
	}
}

// M2: an idle loan whose read is not OK is loud after 60 s too.
func TestIdleLoan_notReadable_isLoudAfter60s(t *testing.T) {
	al := &recAlerts{}
	f, _, be, run := stuckRig(al)
	b := addr(1)
	f.events[12] = []RuleEvent{{Borrower: b}}
	f.loans[b] = LoanRead{Borrower: b} // ReadOK false
	run(70)
	before := be.n
	run(30)
	if stuckAlerts(al) != 1 || be.n != before {
		t.Errorf("alerts %d heartbeats %d -> %d", stuckAlerts(al), before, be.n)
	}
}

// The real chain: Cleared needs the nonce used and every hash cleanly not found, from one node; an error is never a clear.
func TestRealChain_Cleared_onlyOnAUsedNonceAndCleanNotFound(t *testing.T) {
	chain, n := stubChain(t)
	ctx := context.Background()
	h := common.Hash{9}
	if head, ok, err := chain.Cleared(ctx, 3, []common.Hash{h}); err != nil || !ok || head.Number == 0 {
		t.Errorf("a used nonce and a clean not found: head %+v ok %v err %v", head, ok, err)
	}
	if _, ok, err := chain.Cleared(ctx, 7, []common.Hash{h}); err != nil || ok {
		t.Errorf("a nonce that is not used: ok %v err %v", ok, err)
	}
	n.value("eth_getTransactionReceipt", map[string]any{})
	if _, ok, _ := chain.Cleared(ctx, 3, []common.Hash{h}); ok {
		t.Error("cleared with a receipt answered")
	}
	n.mu.Lock()
	n.fail = true
	n.mu.Unlock()
	if _, ok, err := chain.Cleared(ctx, 3, []common.Hash{h}); ok || err == nil {
		t.Errorf("an error was taken as cleared: ok %v err %v", ok, err)
	}
}

type recFail struct {
	recAlerts
	failFirst, tries int
}

func (a *recFail) Alert(c context.Context, x Alert) error {
	if a.tries++; a.tries <= a.failFirst {
		return errors.New("webhook 429")
	}
	return a.recAlerts.Alert(c, x)
}

// Review 5, case 1: the webhook fails once when a loan becomes stuck; the alert is tried again at the next look, back-off or not.
func TestStuckAlert_aFailedWebhook_isRetried(t *testing.T) {
	al := &recFail{failFirst: 1}
	f, _, _, run := stuckRig(al)
	f.under(addr(1))
	f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return refuse("StaleFeed", "StaleFeed") }
	run(400)
	if stuckAlerts(&al.recAlerts) != 1 {
		t.Errorf("tries %d delivered %d: a loan stuck for minutes sent no alert after one failed post", al.tries, stuckAlerts(&al.recAlerts))
	}
}

// Review 5, case 2: five odd loans use up the limit; a real loan refused for long still gets heard of, in one summary alert.
func TestStuckAlert_limitHeldBack_sendsOneSummaryWithTheAddresses(t *testing.T) {
	al := &recAlerts{}
	f, _, _, run := stuckRig(al)
	f.badLoans = map[common.Address]bool{}
	for i := 1; i <= 5; i++ {
		f.under(addr(byte(i)))
		f.badLoans[addr(byte(i))] = true
	}
	real := addr(9)
	f.under(real)
	f.simulate = func(common.Address, bool, *big.Int) loan.SimResult { return refuse("StaleFeed", "StaleFeed") }
	run(400)
	var summaries []Alert
	for _, a := range al.got {
		if a.Kind == AlertStuckSummary {
			summaries = append(summaries, a)
		}
	}
	if len(summaries) != 1 || !strings.Contains(summaries[0].Text, "1 more loan") {
		t.Fatalf("summaries %+v, want one for the one loan the limit held back", summaries)
	}
	// Every one of the six loans is heard of: five by their own alert, the sixth in the summary.
	for _, b := range []common.Address{addr(1), addr(2), addr(3), addr(4), addr(5), real} {
		heard := strings.Contains(summaries[0].Text, b.Hex())
		for _, a := range al.got {
			heard = heard || (a.Kind == AlertProtectStuck && a.Borrower == b)
		}
		if !heard {
			t.Errorf("loan %s was never heard of", b.Hex())
		}
	}
}
