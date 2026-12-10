package keeper

import (
	"context"
	"errors"
	"math/big"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// stepRig runs cycles of dt seconds of block time and returns the heartbeats and alerts seen after the first 60 s window.
func stepRig(r *rig, cycles int, dt uint64) {
	for range cycles {
		r.f.block(dt)
		_ = r.k.Tick(context.Background())
	}
}

// The rule of the whole keeper: a loan with an active rule that cannot be checked or protected for 60 s ends the heartbeat and sends one
// alert. Each path below is one way the check fails while the cycle goes on.
func assertLoud(t *testing.T, r *rig, what string) {
	t.Helper()
	stepRig(r, 20, 2) // 40 s: the loan is not yet called failing
	if r.beats.n == 0 {
		t.Fatalf("%s: no heartbeat in the first 40 s", what)
	}
	stepRig(r, 25, 2) // 90 s in all
	before := r.beats.n
	stepRig(r, 20, 2)
	if r.beats.n != before {
		t.Errorf("%s: heartbeats went on (%d more) after 60 s of a loan that cannot be checked", what, r.beats.n-before)
	}
	n := 0
	for _, a := range r.alerts.got {
		if a.Kind == AlertProtectStuck {
			n++
		}
	}
	if n != 1 {
		t.Errorf("%s: %d alerts %+v, want one", what, n, r.alerts.got)
	}
}

func TestAudit_previewReadFails_isLoudAfter60s(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.previewErr = errors.New("rpc transport error")
	assertLoud(t, r, "preview")
}

func TestAudit_loanReadNotOK_forAWatchedLoan_isLoudAfter60s(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	r.tick(2) // found, watched, protected once
	lr := r.f.loans[b]
	lr.ReadOK = false
	r.f.loans[b] = lr
	r.f.hold = false
	assertLoud(t, r, "unreadable loan")
}

func TestAudit_emptyRevert_isLoudAfter60s(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.preview = func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
		return Plan{}, loan.SimResult{Empty: true}
	}
	assertLoud(t, r, "empty revert")
}

func TestAudit_sendRefused_isLoudAfter60s(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.sendErr = errors.New("nonce read failed")
	assertLoud(t, r, "send refused")
}

// An in-flight transaction that never clears: the stuck alert goes out, and the heartbeat stops with it.
func TestAudit_stuckInFlight_stopsTheHeartbeat(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true
	r.f.maxCost = big.NewInt(1) // every bump is over the cap
	stepRig(r, 30, 2)
	n := r.beats.n
	stepRig(r, 10, 2)
	if len(r.alerts.got) == 0 || r.beats.n != n {
		t.Errorf("alerts %d, heartbeats %d -> %d: a stuck transaction must end the heartbeat", len(r.alerts.got), n, r.beats.n)
	}
}

// Restart recovery that cannot read the nonces keeps the keeper from ever protecting: no healthy heartbeat.
func TestAudit_recoveryNeverSucceeds_noHeartbeat(t *testing.T) {
	r := newRig(t)
	r.f.under(addr(1))
	r.f.noncesErr = errors.New("rpc transport error")
	stepRig(r, 30, 2)
	if r.beats.n != 0 {
		t.Errorf("%d heartbeats while no protect can ever be sent", r.beats.n)
	}
}

type ctxAlerts struct{ got int }

func (c *ctxAlerts) Alert(ctx context.Context, _ Alert) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	c.got++
	return nil
}

// A cycle that ends at its timeout still delivers its alert.
func TestAudit_anAlertIsDelivered_afterTheCycleContextEnded(t *testing.T) {
	f := newFake()
	ca := &ctxAlerts{}
	k := New(f, DefaultSettings(), ca, nil, nil)
	ctx, cancel := context.WithTimeout(context.Background(), time.Nanosecond)
	defer cancel()
	time.Sleep(time.Millisecond)
	k.alert(ctx, Alert{Kind: AlertProtectStuck, Text: "x"})
	if ca.got != 1 {
		t.Error("the alert was lost with the cycle's context")
	}
}

// The idle read that keeps failing for 60 s ends the heartbeat (and one alert goes out).
func TestAudit_idleReadFailingFor60s_stopsTheHeartbeat(t *testing.T) {
	f := newFake()
	watched, idle := addr(1), addr(2)
	f.under(watched)
	hi := f.loans[watched]
	hi.HealthFactor = hi.Trigger
	f.loans[watched] = hi
	f.events[12] = []RuleEvent{{Borrower: idle}}
	f.loans[idle] = LoanRead{Borrower: idle, ReadOK: true}
	set := DefaultSettings()
	set.HeartbeatEvery, set.ScanEvery, set.IdleEvery = 0, 0, 0
	al, be := &recAlerts{}, &recBeats{}
	clock := time.Unix(16_000_000, 0)
	k := New(idleFail{f, idle}, set, al, be, nil)
	k.now = func() time.Time { return clock }
	for range 100 {
		clock = clock.Add(time.Second)
		f.block(1)
		_ = k.Tick(context.Background())
	}
	n := be.n
	for range 20 {
		clock = clock.Add(time.Second)
		f.block(1)
		_ = k.Tick(context.Background())
	}
	if be.n != n || countAlerts(&rig{alerts: al}, AlertIdleDown) != 1 {
		t.Errorf("heartbeats %d -> %d, idle alerts %d", n, be.n, countAlerts(&rig{alerts: al}, AlertIdleDown))
	}
}

// A pending protect whose recheck keeps failing for a reason that is not a guard refusal is kept (never cancelled by mistake), but a
// minute of it is loud.
func TestAudit_recheckOfAPendingProtectKeepsFailing_isLoudAfter60s(t *testing.T) {
	r := newRig(t)
	r.k.set.WaitBlocks = 2
	r.f.under(addr(1))
	r.f.hold = true
	r.tick(2)
	r.f.simulate = func(common.Address, bool, *big.Int) loan.SimResult {
		return loan.SimResult{Name: "Error", Reason: "IG"}
	}
	stepRig(r, 40, 2) // past the minute
	before := r.beats.n
	stepRig(r, 20, 2)
	n := 0
	for _, a := range r.alerts.got {
		if a.Kind == AlertProtectStuck {
			n++
		}
	}
	if r.beats.n != before || n == 0 {
		t.Errorf("heartbeats %d -> %d, alerts %d: a recheck that fails for a minute must be loud", before, r.beats.n, n)
	}
}
