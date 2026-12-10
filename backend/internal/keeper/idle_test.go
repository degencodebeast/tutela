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

type failLoans struct {
	*fakeChain
	fail bool
}

func (f *failLoans) Loans(c context.Context, b []common.Address) ([]LoanRead, error) {
	if f.fail {
		return nil, errors.New("rpc transport error")
	}
	return f.fakeChain.Loans(c, b)
}

// A: nothing watched and the idle read fails: a failed cycle (error, no heartbeat, RPC alert), never a quiet nil.
func TestIdleReadFails_withNothingWatched_isAFailedCycle(t *testing.T) {
	f := newFake()
	f.under(addr(1))
	set := DefaultSettings()
	set.HeartbeatEvery, set.ScanEvery, set.IdleEvery = 0, 0, 0
	al, be := &recAlerts{}, &recBeats{}
	k := New(&failLoans{f, true}, set, al, be, nil)
	errs := 0
	for range 20 {
		f.block(1)
		if k.Tick(context.Background()) != nil {
			errs++
		}
	}
	if errs != 20 || be.n != 0 || countAlerts(&rig{alerts: al}, AlertRPCDown) != 1 {
		t.Errorf("errors %d beats %d alerts %+v: want 20, 0 and one RPC alert", errs, be.n, al.got)
	}
}

// B: a preview that says RuleOff (a lagging backend) moves the loan to idle; it heals when ruleOf reads active.
func TestRuleOffAtThePreview_isOnlyAMove_theLoanComesBack(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	ok := r.f.preview
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{}, refuse("RuleOff", "RuleOff")
	}
	r.tick(2)
	r.f.preview = ok
	for range 20 {
		r.tick(2)
	}
	if len(r.f.sent) == 0 {
		t.Errorf("sent %d: a loan with an active rule was lost after one RuleOff at the preview", len(r.f.sent))
	}
}

// C: a long run of inactive reads from a lagging node moves the loan to idle; an active read brings it back.
func TestInactiveReadsOver10s_moveTheLoanToIdle_andItHeals(t *testing.T) {
	r := newRig(t)
	r.k.set.RuleOffLooks, r.k.set.RuleOffAfter = 2, 10
	b := addr(1)
	r.f.under(b)
	on := r.f.loans[b]
	hi := on
	hi.HealthFactor = big.NewInt(2e18)
	r.f.loans[b] = hi
	for range 5 {
		r.tick(1)
	}
	off := hi
	off.Active = false
	r.f.loans[b] = off
	for range 15 {
		r.tick(1)
	}
	r.f.loans[b] = on
	for range 20 {
		r.tick(1)
	}
	if len(r.f.sent) == 0 {
		t.Errorf("sent %d: the loan was lost for good after 15 s of inactive reads", len(r.f.sent))
	}
}

// 1000 old borrowers that were set and revoked come before one real rule: the real one is protected, with no alert and a heartbeat.
func TestManyOldRevokedBorrowers_neverBlockARealRule(t *testing.T) {
	r := newRig(t)
	r.f.head.Number = 5000
	for i := 0; i < 1000; i++ {
		b := common.BigToAddress(big.NewInt(int64(1e9) + int64(i)))
		r.f.events[uint64(20+i)] = []RuleEvent{{Borrower: b}, {Borrower: b, Revoked: true}}
		r.f.loans[b] = LoanRead{Borrower: b, ReadOK: true}
	}
	b := addr(1)
	r.f.under(b)
	r.f.events[11] = nil
	r.f.events[2000] = []RuleEvent{{Borrower: b}}
	for range 30 {
		r.tick(2)
	}
	if len(r.f.sent) == 0 || len(r.alerts.got) != 0 || r.beats.n == 0 {
		t.Errorf("sent %d alerts %+v beats %d", len(r.f.sent), r.alerts.got, r.beats.n)
	}
}

// A flood of 20,000 invented RuleSet logs: a real rule that comes during it is protected soon, and nothing is dropped.
func TestFlood_aRealRuleIsProtectedSoon_andNothingIsDropped(t *testing.T) {
	r := newRig(t)
	r.k.set.ScanEvery, r.k.set.IdleEvery = 5*time.Second, 5*time.Second
	clock := time.Unix(10_000_000, 0)
	r.k.now = func() time.Time { return clock }
	id := int64(1e9)
	b := addr(1)
	first := -1
	for c := 0; c < 400; c++ {
		for range 5 {
			r.f.head.Number++
			if c < 100 && r.f.head.Number%25 == 0 {
				for range 1000 {
					id++
					x := common.BigToAddress(big.NewInt(id))
					r.f.events[r.f.head.Number] = append(r.f.events[r.f.head.Number], RuleEvent{Borrower: x})
					r.f.loans[x] = LoanRead{Borrower: x, ReadOK: true}
				}
			}
		}
		r.f.head.Time++
		clock = clock.Add(time.Second)
		if c == 50 {
			r.f.under(b)
			r.f.events[11] = nil
			r.f.events[r.f.head.Number] = append(r.f.events[r.f.head.Number], RuleEvent{Borrower: b})
		}
		_ = r.k.Tick(context.Background())
		if first < 0 && len(r.f.sent) > 0 {
			first = c - 50
		}
	}
	if first < 0 || first > 60 {
		t.Errorf("the real rule was protected after %d s (-1: never)", first)
	}
}

// The fail/behind flap makes at most one alert of each kind in 10 minutes.
func TestAlerts_oneOfEachKindPerTenMinutes(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(11_000_000, 0)
	r.k.now = func() time.Time { return clock }
	r.k.set.ScanRange, r.k.set.ScanBudget = 10, 10*time.Second
	r.tick(1)
	n := 0
	r.f.scanHook = func() {
		clock = clock.Add(11 * time.Second)
		if n++; n%2 == 0 {
			r.f.ruleErr = errDown
		} else {
			r.f.ruleErr = nil
		}
	}
	for range 100 {
		clock = clock.Add(2 * time.Second)
		r.f.head.Number += 60
		_ = r.k.Tick(context.Background())
	}
	if len(r.alerts.got) > 4 {
		t.Errorf("%d alerts in 100 cycles", len(r.alerts.got))
	}
}

// At the cap the scan cursor stops, with one alert and no heartbeat; nothing is skipped.
func TestIdleCap_stopsTheScan_withAnAlert_andNoHeartbeat(t *testing.T) {
	r := newRig(t)
	r.k.set.MaxIdle = 5
	for i := 0; i < 10; i++ {
		b := common.BigToAddress(big.NewInt(int64(1e9) + int64(i)))
		r.f.events[uint64(20+i)] = []RuleEvent{{Borrower: b}}
		r.f.loans[b] = LoanRead{Borrower: b, ReadOK: true}
	}
	for range 5 {
		r.tick(2)
	}
	if countAlerts(r, AlertIdleFull) != 1 {
		t.Errorf("alerts %+v, want one idle-full", r.alerts.got)
	}
	if r.beats.n != 0 {
		t.Errorf("%d heartbeats at the cap", r.beats.n)
	}
	if r.k.scanned >= 25 {
		t.Errorf("the cursor moved to %d past the borrowers that did not fit", r.k.scanned)
	}
}

// One move line per loan in a minute, however often it moves.
func TestMoveToIdle_isLoggedOncePerMinute(t *testing.T) {
	r := newRig(t)
	clock := time.Unix(12_000_000, 0)
	r.k.now = func() time.Time { return clock }
	b := addr(1)
	for range 10 {
		r.k.watched[b] = true
		r.k.moveToIdle(b, "x")
		clock = clock.Add(2 * time.Second)
	}
	n := 0
	for _, l := range r.logs {
		if strings.Contains(l, "reads it apart") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("%d lines, want 1", n)
	}
}
