package keeper

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// fakeChain is a scripted chain for the decision rules. Each field is read when the keeper calls it.
type fakeChain struct {
	mu         sync.Mutex
	head       Head
	headErr    error
	deploy     uint64
	events     map[uint64][]RuleEvent
	scans      [][2]uint64
	loans      map[common.Address]LoanRead
	loansCalls int
	params     Params
	borrower   map[common.Address]BorrowerRead
	preview    func(b common.Address, zero bool, max *big.Int) (Plan, loan.SimResult)
	simulate   func(b common.Address, zero bool, max *big.Int) loan.SimResult
	previews   int
	sims       []simCall
	sent       []simCall
	receipt    Receipt
	balance    *big.Int
}

type simCall struct {
	b    common.Address
	zero bool
	max  *big.Int
}

func usdc(n int64) *big.Int { return new(big.Int).Mul(big.NewInt(n), big.NewInt(1e6)) }

func newFake() *fakeChain {
	return &fakeChain{
		head:     Head{Number: 100, Time: 1_000_000},
		deploy:   10,
		events:   map[uint64][]RuleEvent{},
		loans:    map[common.Address]LoanRead{},
		borrower: map[common.Address]BorrowerRead{},
		params:   Params{MinRepay: usdc(5), MinTip: big.NewInt(100_000), BudgetWindow: 120, TwapWindow: 60},
		receipt:  Receipt{Success: true},
		balance:  big.NewInt(5e18),
		preview: func(common.Address, bool, *big.Int) (Plan, loan.SimResult) {
			return Plan{Repay: usdc(800), Tip: big.NewInt(800_000)}, loan.SimResult{OK: true}
		},
		simulate: func(common.Address, bool, *big.Int) loan.SimResult { return loan.SimResult{OK: true} },
	}
}

func addr(n byte) common.Address { return common.BytesToAddress([]byte{0xb0, n}) }

// under puts a loan under its trigger (health factor 1.10, trigger 1.15) with a full budget and nothing else wrong.
func (f *fakeChain) under(b common.Address) {
	f.events[11] = append(f.events[11], RuleEvent{Borrower: b})
	f.loans[b] = LoanRead{Borrower: b, Active: true, HasLoan: true, HealthFactor: big.NewInt(1.10e18), Trigger: big.NewInt(1.15e18), ReadOK: true}
	f.borrower[b] = BorrowerRead{Status: loan.StatusOn, BudgetLeft: usdc(1000)}
}

func (f *fakeChain) block(dt uint64) { f.head.Number++; f.head.Time += dt }

func (f *fakeChain) Head(context.Context) (Head, error) { return f.head, f.headErr }
func (f *fakeChain) DeployBlock() uint64                { return f.deploy }
func (f *fakeChain) RuleEvents(_ context.Context, from, to uint64) ([]RuleEvent, error) {
	f.scans = append(f.scans, [2]uint64{from, to})
	var out []RuleEvent
	for n := from; n <= to; n++ {
		out = append(out, f.events[n]...)
	}
	return out, nil
}
func (f *fakeChain) Loans(_ context.Context, bs []common.Address) ([]LoanRead, error) {
	f.loansCalls++
	out := make([]LoanRead, 0, len(bs))
	for _, b := range bs {
		out = append(out, f.loans[b])
	}
	return out, nil
}
func (f *fakeChain) Params(context.Context) (Params, error) { return f.params, nil }
func (f *fakeChain) Borrower(_ context.Context, b common.Address) (BorrowerRead, error) {
	return f.borrower[b], nil
}
func (f *fakeChain) Preview(_ context.Context, b common.Address, zero bool, max *big.Int) (Plan, loan.SimResult, error) {
	f.previews++
	p, r := f.preview(b, zero, max)
	return p, r, nil
}
func (f *fakeChain) Simulate(_ context.Context, b common.Address, zero bool, max *big.Int) (loan.SimResult, error) {
	f.sims = append(f.sims, simCall{b, zero, new(big.Int).Set(max)})
	return f.simulate(b, zero, max), nil
}
func (f *fakeChain) Send(_ context.Context, b common.Address, zero bool, max *big.Int) (common.Hash, error) {
	f.sent = append(f.sent, simCall{b, zero, new(big.Int).Set(max)})
	return common.BigToHash(big.NewInt(int64(len(f.sent)))), nil
}
func (f *fakeChain) Wait(context.Context, common.Hash) (Receipt, error) { return f.receipt, nil }
func (f *fakeChain) Balance(context.Context) (*big.Int, error)          { return f.balance, nil }

type recAlerts struct{ got []Alert }

func (r *recAlerts) Alert(_ context.Context, a Alert) error { r.got = append(r.got, a); return nil }

type recBeats struct {
	n   int
	err error
}

func (r *recBeats) Beat(context.Context) error { r.n++; return r.err }

func refuse(name, reason string) loan.SimResult { return loan.SimResult{Name: name, Reason: reason} }

type rig struct {
	t      *testing.T
	f      *fakeChain
	k      *Keeper
	alerts *recAlerts
	beats  *recBeats
	logs   []string
}

func newRig(t *testing.T) *rig {
	f := newFake()
	r := &rig{t: t, f: f, alerts: &recAlerts{}, beats: &recBeats{}}
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	r.k = New(f, set, r.alerts, r.beats, func(format string, args ...any) { r.logs = append(r.logs, sprintf(format, args...)) })
	return r
}

// tick moves the chain one block of dt seconds and runs the keeper.
func (r *rig) tick(dt uint64) {
	r.t.Helper()
	r.f.block(dt)
	if err := r.k.Tick(context.Background()); err != nil {
		r.t.Fatalf("tick: %v", err)
	}
}

var errDown = errors.New("rpc transport error")

func sprintf(format string, args ...any) string { return fmt.Sprintf(format, args...) }

var _ = time.Second
