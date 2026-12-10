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
	mu           sync.Mutex
	head         Head
	headErr      error
	deploy       uint64
	events       map[uint64][]RuleEvent
	scans        [][2]uint64
	loans        map[common.Address]LoanRead
	loansCalls   int
	params       Params
	borrower     map[common.Address]BorrowerRead
	preview      func(b common.Address, zero bool, max *big.Int) (Plan, loan.SimResult)
	simulate     func(b common.Address, zero bool, max *big.Int) loan.SimResult
	previews     int
	sims         []simCall
	sent         []simCall
	receipt      Receipt
	balance      *big.Int
	hashN        int64
	pending      uint64
	latest       uint64
	nonceOf      map[common.Hash]uint64
	hold         bool
	receiptErr   error
	minedOnly    map[common.Hash]bool
	replaced     []simCall
	fees         []Sent
	cancels      []Sent
	maxCost      *big.Int // total cost cap: 1,000,000 gas x the next fee cap; nil is no cap
	receiptReads int
	onLoans      func() // runs when Loans is read (a transaction can mine between two reads)
	sendLost     bool   // Send signs and the node keeps the transaction, but the answer is lost
	noncesErr    error  // the nonce read fails
	cancelErr    error  // every restart cancel fails
	autoAdvance  bool   // each Head read is a new block, as a running chain gives
	nilReads     int    // the next this many receipt reads find nothing
	dropped      bool   // the node no longer knows any transaction
	sendErr      error
	loansErr     error
	ruleErr      error  // the log query fails
	logHead      uint64 // the head of the log node (0: it is at the head the keeper reads)
	scanHook     func() // runs on each log query
	cleared      bool   // Cleared answers yes
	clearedErr   error  // Cleared fails
	clearCalls   int
	badLoans     map[common.Address]bool // the preview read fails for these loans
	previewErr   error                   // the preview read fails
	scanBlock    bool                    // a log query waits for its context to end
	maxBatch     int                     // the largest batch of borrowers one Loans read was asked for
	batchErrOver int                     // a Loans read of more borrowers than this fails (0: never)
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
		nonceOf:  map[common.Hash]uint64{},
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

func (f *fakeChain) Head(context.Context) (Head, error) {
	if f.autoAdvance {
		f.block(2)
	}
	return f.head, f.headErr
}
func (f *fakeChain) DeployBlock() uint64 { return f.deploy }
func (f *fakeChain) RuleEvents(ctx context.Context, from, to uint64) ([]RuleEvent, uint64, error) {
	f.scans = append(f.scans, [2]uint64{from, to})
	if f.scanBlock && len(f.scans) > 1 {
		select {
		case <-ctx.Done():
			return nil, 0, ctx.Err()
		case <-time.After(3 * time.Second):
		}
	}
	if f.scanHook != nil {
		f.scanHook()
	}
	if f.ruleErr != nil {
		return nil, 0, f.ruleErr
	}
	if f.logHead != 0 && to > f.logHead {
		to = f.logHead // a node clamps to its own head
	}
	if to < from {
		return nil, from - 1, nil
	}
	var out []RuleEvent
	for n := from; n <= to; n++ {
		for _, e := range f.events[n] {
			e.Block = n
			out = append(out, e)
		}
	}
	return out, to, nil
}
func (f *fakeChain) Loans(_ context.Context, bs []common.Address) ([]LoanRead, error) {
	f.loansCalls++
	f.maxBatch = max(f.maxBatch, len(bs))
	if f.batchErrOver > 0 && len(bs) > f.batchErrOver {
		return nil, errors.New("rpc transport error")
	}
	if f.onLoans != nil {
		f.onLoans()
	}
	if f.loansErr != nil && f.loansCalls >= 2 {
		return nil, f.loansErr
	}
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
	if f.previewErr != nil || f.badLoans[b] {
		return Plan{}, loan.SimResult{}, errors.New("rpc transport error")
	}
	p, r := f.preview(b, zero, max)
	return p, r, nil
}
func (f *fakeChain) Simulate(_ context.Context, b common.Address, zero bool, max *big.Int) (loan.SimResult, error) {
	f.sims = append(f.sims, simCall{b, zero, new(big.Int).Set(max)})
	return f.simulate(b, zero, max), nil
}
func (f *fakeChain) newSent(nonce uint64, prev *Sent) Sent {
	f.hashN++
	tip, feeCap := big.NewInt(1e9), big.NewInt(3e9)
	if prev != nil {
		tip, feeCap = bump(prev.TipCap), bump(prev.FeeCap)
	}
	return Sent{Hash: common.BigToHash(big.NewInt(f.hashN)), Nonce: nonce, TipCap: tip, FeeCap: feeCap}
}

// Send takes the next nonce of the account, as a node's pending count does.
func (f *fakeChain) Send(_ context.Context, b common.Address, zero bool, max *big.Int) (Sent, error) {
	if f.sendErr != nil {
		return Sent{}, f.sendErr
	}
	f.sent = append(f.sent, simCall{b, zero, new(big.Int).Set(max)})
	s := f.newSent(f.pending, nil)
	f.pending++
	f.nonceOf[s.Hash] = s.Nonce
	if f.sendLost {
		return s, &UnconfirmedSend{Sent: s, Err: errors.New("read: connection reset")}
	}
	return s, nil
}
func (f *fakeChain) Replace(_ context.Context, prev Sent, b common.Address, zero bool, max *big.Int) (Sent, error) {
	if f.overCap(prev) {
		return Sent{}, ErrCostCap
	}
	f.replaced = append(f.replaced, simCall{b, zero, new(big.Int).Set(max)})
	s := f.newSent(prev.Nonce, &prev)
	f.fees = append(f.fees, s)
	return s, nil
}
func (f *fakeChain) Cancel(_ context.Context, prev Sent) (Sent, error) {
	if f.overCap(prev) {
		return Sent{}, ErrCostCap
	}
	s := f.newSent(prev.Nonce, &prev)
	f.cancels = append(f.cancels, s)
	return s, nil
}
func (f *fakeChain) CancelNonce(_ context.Context, nonce uint64, attempt int) (Sent, error) {
	if f.cancelErr != nil {
		return Sent{}, f.cancelErr
	}
	s := f.newSent(nonce, nil)
	f.cancels = append(f.cancels, s)
	return s, nil
}

// Receipt answers nil while hold is set, else the scripted outcome. A hash in minedOnly mines alone.
func (f *fakeChain) Receipt(_ context.Context, h common.Hash) (*Receipt, error) {
	f.receiptReads++
	if f.receiptErr != nil {
		return nil, f.receiptErr
	}
	if f.minedOnly != nil {
		if f.minedOnly[h] {
			r := f.receipt
			return &r, nil
		}
		return nil, nil
	}
	if f.hold {
		return nil, nil
	}
	if f.nilReads > 0 {
		f.nilReads--
		return nil, nil
	}
	r := f.receipt
	return &r, nil
}
func (f *fakeChain) Nonces(context.Context) (uint64, uint64, error) {
	if f.noncesErr != nil {
		return 0, 0, f.noncesErr
	}
	return f.latest, f.pending, nil
}
func (f *fakeChain) Balance(context.Context) (*big.Int, error) { return f.balance, nil }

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
	set.WaitBlocks = 10                       // the tests count in blocks; the production default (100) is checked in TestDefaultSettings_*
	set.RuleOffLooks, set.RuleOffAfter = 1, 0 // most tests drop a loan on its first inactive read; the defaults are tested on their own
	set.IdleEvery = 0                         // idle borrowers are read on every cycle in the tests
	set.ScanEvery = 0                         // the tests scan on every cycle
	set.DropAfter = 2                         // two looks, 2 s of block time apart (one block of dt 2): the production default (10 s) is checked on its own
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

// overCap says whether the next bump of prev would cost more than the cap (a fake gas of 1,000,000).
func (f *fakeChain) overCap(prev Sent) bool {
	return f.maxCost != nil && new(big.Int).Mul(bump(prev.FeeCap), big.NewInt(1_000_000)).Cmp(f.maxCost) > 0
}

func (f *fakeChain) Known(context.Context, common.Hash) (bool, error) { return !f.dropped, nil }

func (f *fakeChain) Cleared(context.Context, uint64, []common.Hash) (Head, bool, error) {
	f.clearCalls++
	return f.head, f.cleared, f.clearedErr
}
