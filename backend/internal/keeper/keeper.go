package keeper

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// Settings are the keeper's defaults. The builder can change them (spec 4.6).
type Settings struct {
	// StuckAfter is N: counted failures for one loan before the "protect stuck" alert (start 3).
	StuckAfter int
	// Backoff is the first wait after the stuck alert, in seconds of block time; it doubles up to BackoffMax.
	Backoff, BackoffMax uint64
	// SettleWindow is how long a "Waiting for prices to settle" refusal is not a failure: 2 TWAP windows.
	SettleWindow uint64
	// Recheck is how often a "needs you" loan's borrower-state reads run again, in seconds of block time.
	Recheck uint64
	// CutPercents are the shares of the largest passing size that a cut call tries, in order (70 to 80%).
	CutPercents []int64
	// DownAfter is the number of failed ticks in a row before the "RPC down" alert.
	DownAfter int
	// LowGasWei: an alert when the keeper's balance falls below it. Nil turns the check off.
	LowGasWei *big.Int
	// HeartbeatEvery is the least wall time between two heartbeats.
	HeartbeatEvery time.Duration
	// ScanRange bounds each log query of the rule scan.
	ScanRange uint64
	// Debug logs one line per watched loan per cycle (its health factor and trigger).
	Debug bool
	// CycleTimeout bounds one whole cycle (Run gives each Tick this long); 0 means no bound.
	CycleTimeout time.Duration
	// WaitBlocks is how many blocks a sent protect may stay without a receipt before the keeper looks again and replaces
	// or cancels it (default 10, about 20 s on Base).
	WaitBlocks uint64
	// MaxBumps is how many times one transaction's fee is raised before the stuck alert.
	MaxBumps int
}

// DefaultSettings are the starting values.
func DefaultSettings() Settings {
	return Settings{
		StuckAfter: 3, Backoff: 30, BackoffMax: 600, SettleWindow: 120, Recheck: 30,
		CutPercents: []int64{75, 70, 80}, DownAfter: 3,
		LowGasWei: new(big.Int).Div(big.NewInt(1e18), big.NewInt(100)), HeartbeatEvery: time.Minute, ScanRange: 10_000, WaitBlocks: 10, MaxBumps: 3, CycleTimeout: DefaultCycleTimeout,
	}
}

// Alerter sends an alert to the operator. Heartbeater pings the outside monitor.
type Alerter interface {
	Alert(ctx context.Context, a Alert) error
}
type Heartbeater interface {
	Beat(ctx context.Context) error
}

// Keeper holds the keeper's memory: the watched loans and each loan's state.
type Keeper struct {
	chain     Chain
	set       Settings
	alerts    Alerter
	heartbeat Heartbeater
	logf      func(format string, args ...any)
	now       func() time.Time

	scanned     uint64 // the last block the rule scan covered
	started     bool
	watched     map[common.Address]bool
	state       map[common.Address]*loanState
	lastHead    uint64
	failedTicks int
	down        bool
	lowGas      bool
	lastBeat    time.Time
	inflight    *inflight
	capAlerted  bool
	recovery    []*recovering
	recovered   bool
}

type loanState struct {
	status      Status
	stuck       bool
	backoff     uint64
	settleSince uint64
}

// New makes a keeper. alerts, heartbeat and logf may be nil.
func New(chain Chain, set Settings, alerts Alerter, heartbeat Heartbeater, logf func(string, ...any)) *Keeper {
	if logf == nil {
		logf = func(string, ...any) {}
	}
	return &Keeper{chain: chain, set: set, alerts: alerts, heartbeat: heartbeat, logf: logf, now: time.Now,
		watched: map[common.Address]bool{}, state: map[common.Address]*loanState{}}
}

// Status reports the keeper's view of one loan.
func (k *Keeper) Status(b common.Address) Status {
	if s, ok := k.state[b]; ok {
		return s.status
	}
	return Status{Kind: KindWatching}
}

// Watched lists the borrowers the keeper watches now.
func (k *Keeper) Watched() []common.Address {
	out := make([]common.Address, 0, len(k.watched))
	for b := range k.watched {
		out = append(out, b)
	}
	sort.Slice(out, func(i, j int) bool { return strings.Compare(out[i].Hex(), out[j].Hex()) < 0 })
	return out
}

func (k *Keeper) st(b common.Address) *loanState {
	s, ok := k.state[b]
	if !ok {
		s = &loanState{status: Status{Kind: KindWatching}}
		k.state[b] = s
	}
	return s
}

// Tick runs one cycle for the latest block. It does nothing when the block was already handled. An error means the
// chain could not be read this cycle; it is already logged and counted toward the down alert.
func (k *Keeper) Tick(ctx context.Context) error {
	head, err := k.chain.Head(ctx)
	if err != nil {
		return k.readFailed(ctx, "head", err)
	}
	if k.started && head.Number == k.lastHead {
		return nil
	}
	if !k.recovered {
		k.recover(ctx)
	}
	if k.busy() {
		// One protect is in flight (or a restart cancel): read its receipt once, never wait, and send nothing above it.
		k.advance(ctx, head)
		k.lastHead, k.started = head.Number, true
		k.healthy(ctx)
		return nil
	}
	if err := k.syncRules(ctx, head); err != nil {
		return k.readFailed(ctx, "rules", err)
	}
	borrowers := k.Watched()
	var loans []LoanRead
	if len(borrowers) > 0 {
		if loans, err = k.chain.Loans(ctx, borrowers); err != nil {
			return k.readFailed(ctx, "loans", err)
		}
	}
	var plans []*sendPlan
	var par *Params
	for _, lr := range loans {
		if k.set.Debug && lr.ReadOK && lr.HasLoan {
			k.logf("cycle block %d time %d: loan %s health factor %s trigger %s active %v", head.Number, head.Time, lr.Borrower.Hex(), loan.FormatHealthFactor(lr.HealthFactor), loan.FormatHealthFactor(lr.Trigger), lr.Active)
		}
		p, err := k.handle(ctx, head, lr, &par)
		if err != nil {
			k.logf("loan %s: read failed, trying again next block: %v", lr.Borrower.Hex(), err)
			continue
		}
		if p != nil {
			plans = append(plans, p)
		}
	}
	k.sendFirst(ctx, head, plans)
	k.lastHead, k.started = head.Number, true
	k.healthy(ctx)
	return nil
}

func (k *Keeper) readFailed(ctx context.Context, what string, err error) error {
	k.failedTicks++
	k.logf("cannot read the chain (%s): %v", what, err)
	if k.failedTicks >= k.set.DownAfter && !k.down {
		k.down = true
		k.alert(ctx, Alert{Kind: AlertRPCDown, Text: "The keeper cannot reach the RPC. No loan is watched until it answers."})
	}
	return err
}

// healthy runs after a tick whose reads all worked: it clears the down state, checks gas and sends the heartbeat.
func (k *Keeper) healthy(ctx context.Context) {
	k.failedTicks = 0
	if k.down {
		k.down = false
		k.alert(ctx, Alert{Kind: AlertRPCUp, Text: "The keeper reaches the RPC again."})
	}
	if k.set.LowGasWei != nil {
		bal, err := k.chain.Balance(ctx)
		switch {
		case err != nil:
			k.logf("cannot read the keeper balance: %v", err)
		case bal.Cmp(k.set.LowGasWei) < 0 && !k.lowGas:
			k.lowGas = true
			k.alert(ctx, Alert{Kind: AlertLowGas, Text: fmt.Sprintf("The keeper balance is %s wei, under the alert level %s wei.", bal, k.set.LowGasWei)})
		case bal.Cmp(k.set.LowGasWei) >= 0:
			k.lowGas = false
		}
	}
	if k.heartbeat != nil && (k.lastBeat.IsZero() || k.now().Sub(k.lastBeat) >= k.set.HeartbeatEvery) {
		if err := k.heartbeat.Beat(ctx); err != nil {
			k.logf("heartbeat failed: %v", err)
		} else {
			k.lastBeat = k.now()
		}
	}
}

func (k *Keeper) alert(ctx context.Context, a Alert) {
	k.logf("ALERT %s: %s", a.Kind, a.Text)
	if k.alerts == nil {
		return
	}
	if err := k.alerts.Alert(ctx, a); err != nil {
		k.logf("alert not delivered: %v", err)
	}
}

// syncRules reads the guard's RuleSet and Revoked events since the last scan, from the deploy block on a fresh start,
// so a restart finds every active rule.
func (k *Keeper) syncRules(ctx context.Context, head Head) error {
	from := k.scanned + 1
	if !k.started && k.scanned == 0 {
		from = k.chain.DeployBlock()
	}
	for from <= head.Number {
		to := min(from+k.set.ScanRange-1, head.Number)
		events, err := k.chain.RuleEvents(ctx, from, to)
		if err != nil {
			return err
		}
		for _, e := range events {
			if e.Revoked {
				delete(k.watched, e.Borrower)
			} else {
				k.watched[e.Borrower] = true
			}
		}
		k.scanned = to
		from = to + 1
	}
	return nil
}

type sendPlan struct {
	borrower common.Address
	zeroTip  bool
	maxRepay *big.Int
	hf       *big.Int // the loan's health factor, to pick the lowest first
}

// handle decides what one watched loan needs in this block. It returns a send plan only for a simulated call that passed.
func (k *Keeper) handle(ctx context.Context, head Head, lr LoanRead, par **Params) (*sendPlan, error) {
	b := lr.Borrower
	if !lr.ReadOK {
		return nil, errors.New("the batched read failed for this loan")
	}
	if !lr.Active {
		k.logf("loan %s: its rule is off now; the keeper stops watching it", b.Hex())
		delete(k.watched, b)
		delete(k.state, b)
		return nil, nil
	}
	if !lr.HasLoan {
		return nil, nil
	}
	s := k.st(b)
	if lr.HealthFactor.Cmp(lr.Trigger) >= 0 {
		if s.stuck || s.status.Kind == KindNeedsYou || s.status.Kind == KindStoppedByUser {
			k.logf("loan %s: %s cleared, the health factor is at or above the trigger", b.Hex(), s.status.Kind)
		}
		*s = loanState{status: Status{Kind: KindWatching}}
		return nil, nil
	}
	if head.Time < s.status.WakeAt {
		return nil, nil
	}
	br, err := k.chain.Borrower(ctx, b)
	if err != nil {
		return nil, err
	}
	if k.borrowerCause(s, head, b, br) {
		return nil, nil
	}
	if *par == nil {
		p, err := k.chain.Params(ctx)
		if err != nil {
			return nil, err
		}
		*par = &p
	}
	p := *par
	left := br.BudgetLeft
	if head.Time < br.Budget.CooldownEnds {
		k.wait(s, b, br.Budget.CooldownEnds, "in the full cooldown")
		return nil, nil
	}
	windowEnd := br.Budget.WindowStart + p.BudgetWindow
	if left.Sign() == 0 {
		k.wait(s, b, max(windowEnd, head.Time+1), "the window's repay budget is used")
		return nil, nil
	}
	plan, err := k.size(ctx, head, s, b, br, p, left, windowEnd)
	if plan != nil {
		plan.hf = lr.HealthFactor
	}
	return plan, err
}

// borrowerCause marks the loan "needs you" or "stopped by user" for a borrower-state cause and says so. No simulation, no retry.
func (k *Keeper) borrowerCause(s *loanState, head Head, b common.Address, br BorrowerRead) bool {
	var kind Kind
	var detail string
	switch br.Status {
	case loan.StatusStopped:
		kind, detail = KindStoppedByUser, "the Taker withdraw allowance is 0 (guard off)"
	case loan.StatusApprovalsRemoved:
		kind, detail = KindNeedsYou, "the Giver or Taker approval was removed (guard off)"
	case loan.StatusNotEnoughStock:
		kind, detail = KindNeedsYou, "the guarded stock is below one minimum slice (guard off)"
	case loan.StatusAllowanceTooLow:
		kind, detail = KindNeedsYou, "the allowance is below one minimum slice (guard off)"
	default:
		if s.status.Kind == KindNeedsYou || s.status.Kind == KindStoppedByUser {
			k.logf("loan %s: %s cleared, the cause is gone", b.Hex(), s.status.Kind)
			s.status = Status{Kind: KindWatching}
		}
		return false
	}
	if s.status.Kind != kind || s.status.Detail != detail {
		k.logf("loan %s: %s: %s; sending nothing", b.Hex(), kind, detail)
	}
	s.stuck, s.settleSince, s.backoff = false, 0, 0
	s.status = Status{Kind: kind, Detail: detail, WakeAt: head.Time + k.set.Recheck}
	return true
}

func (k *Keeper) wait(s *loanState, b common.Address, until uint64, why string) {
	if s.status.Kind != KindWaiting || s.status.Detail != why {
		k.logf("loan %s: waiting, %s, until block time %d (not a failure)", b.Hex(), why, until)
	}
	s.status = Status{Kind: KindWaiting, Detail: why, WakeAt: until, Failures: s.status.Failures}
}

var sizeCauses = map[string]bool{"Oversell": true, "SaleShort": true}

// size finds the call to send. First the uncut size (the guard's own repay, held to the budget left), which keeps the
// minimum tip. Only if that fails for size does it cut to 70 to 80% of the largest passing size.
func (k *Keeper) size(ctx context.Context, head Head, s *loanState, b common.Address, br BorrowerRead, p *Params, left *big.Int, windowEnd uint64) (*sendPlan, error) {
	plan, res, err := k.chain.Preview(ctx, b, false, left)
	if err != nil {
		return nil, err
	}
	if !res.OK {
		return k.refused(s, head, b, br, p, left, windowEnd, res), nil
	}
	zero := plan.Tip.Cmp(p.MinTip) < 0 // a tiny loan: the tip would be under the minimum tip, so ask for none
	if zero {
		if plan, res, err = k.chain.Preview(ctx, b, true, left); err != nil {
			return nil, err
		}
		if !res.OK {
			return k.refused(s, head, b, br, p, left, windowEnd, res), nil
		}
	}
	sim, err := k.chain.Simulate(ctx, b, zero, left)
	if err != nil {
		return nil, err
	}
	if sim.OK {
		s.settleSince = 0
		return &sendPlan{b, zero, left, nil}, nil
	}
	if !sizeCauses[sim.Name] {
		return k.refused(s, head, b, br, p, left, windowEnd, sim), nil
	}
	// Largest passing size among half, a quarter, ... of the uncut repay.
	var largest *big.Int
	for size := new(big.Int).Rsh(plan.Repay, 1); size.Cmp(p.MinRepay) >= 0; size = new(big.Int).Rsh(size, 1) {
		r, err := k.chain.Simulate(ctx, b, zero, size)
		if err != nil {
			return nil, err
		}
		if r.OK {
			largest = size
			break
		}
		if !sizeCauses[r.Name] {
			return k.refused(s, head, b, br, p, left, windowEnd, r), nil
		}
	}
	if largest == nil {
		return k.settling(ctx, s, head, b, sim.Reason), nil
	}
	cands := make([]*big.Int, 0, len(k.set.CutPercents)+1)
	for _, pc := range k.set.CutPercents {
		c := new(big.Int).Div(new(big.Int).Mul(largest, big.NewInt(pc)), big.NewInt(100))
		if c.Cmp(p.MinRepay) >= 0 {
			cands = append(cands, c)
		}
	}
	if len(cands) == 0 {
		cands = append(cands, largest)
	}
	var last loan.SimResult
	for _, c := range cands {
		r, err := k.chain.Simulate(ctx, b, zero, c)
		if err != nil {
			return nil, err
		}
		if r.OK {
			s.settleSince = 0
			k.logf("loan %s: the uncut size does not sell; sending %s of repay units", b.Hex(), c)
			return &sendPlan{b, zero, c, nil}, nil
		}
		last = r
	}
	return k.refused(s, head, b, br, p, left, windowEnd, last), nil
}

// refused sorts a refusal by cause: a wait, an empty-data read failure, a recovered loan, or a counted failure.
func (k *Keeper) refused(s *loanState, head Head, b common.Address, br BorrowerRead, p *Params, left *big.Int, windowEnd uint64, res loan.SimResult) *sendPlan {
	switch {
	case res.Empty:
		k.logf("loan %s: the call reverted with no error data; a read failure, not a guard refusal; trying again next block", b.Hex())
	case res.Name == "WindowBudgetUsed":
		k.wait(s, b, max(windowEnd, head.Time+1), "the window's repay budget is used")
	case res.Name == "InCooldown":
		k.wait(s, b, max(br.Budget.CooldownEnds, endsAt(res.Reason), head.Time+1), "in the full cooldown")
	case res.Name == "HealthAboveTrigger":
		k.logf("loan %s: the guard says the health factor is at or above the trigger now; nothing to protect", b.Hex())
		*s = loanState{status: Status{Kind: KindWatching}}
	case res.Name == "RuleOff":
		k.logf("loan %s: the guard says there is no rule on; the keeper stops watching it", b.Hex())
		delete(k.watched, b)
		delete(k.state, b)
	case res.Name == "RepayBelowMinimum" && left.Cmp(p.MinRepay) < 0:
		k.wait(s, b, max(windowEnd, head.Time+1), "the budget left is under the minimum repay; waiting for the next window")
	default:
		k.count(context.Background(), s, head, b, res.Reason)
	}
	return nil
}

// settling is the jump wait: the floor is above the pool price at every size. It shows "Waiting for prices to
// settle" and does not count for SettleWindow seconds; after that it counts like any market cause.
func (k *Keeper) settling(ctx context.Context, s *loanState, head Head, b common.Address, reason string) *sendPlan {
	if s.settleSince == 0 {
		s.settleSince = head.Time
	}
	if head.Time-s.settleSince <= k.set.SettleWindow {
		if s.status.Detail != "Waiting for prices to settle" {
			k.logf("loan %s: Waiting for prices to settle (no size sells above the floor)", b.Hex())
		}
		s.status = Status{Kind: KindWaiting, Detail: "Waiting for prices to settle", Failures: s.status.Failures}
		return nil
	}
	k.count(ctx, s, head, b, "no size sells above the floor after the settle window: "+reason)
	return nil
}

// count adds one failure for a market cause. At N it raises the stuck alert once, then backs off.
func (k *Keeper) count(ctx context.Context, s *loanState, head Head, b common.Address, reason string) {
	failures := s.status.Failures + 1
	s.status = Status{Kind: KindWatching, Detail: reason, Failures: failures}
	k.logf("loan %s: protect failed (%d of %d): %s", b.Hex(), failures, k.set.StuckAfter, reason)
	if failures < k.set.StuckAfter {
		return
	}
	if !s.stuck {
		s.stuck = true
		s.backoff = k.set.Backoff
		k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("Protect is stuck for %s after %d failures: %s", b.Hex(), failures, reason)})
	} else {
		s.backoff = min(s.backoff*2, k.set.BackoffMax)
	}
	s.status = Status{Kind: KindStuck, Detail: reason, Failures: failures, WakeAt: head.Time + s.backoff}
}

// reverted handles a mined protect that failed. If the price recovered meanwhile, or the rule is gone, it is not a failure.
func (k *Keeper) reverted(ctx context.Context, head Head, s *loanState, b common.Address) {
	now, err := k.chain.Loans(ctx, []common.Address{b})
	if err == nil && len(now) == 1 && now[0].ReadOK && (!now[0].Active || !now[0].HasLoan || now[0].HealthFactor.Cmp(now[0].Trigger) >= 0) {
		k.logf("loan %s: the sent protect reverted after the price recovered; not a failure", b.Hex())
		*s = loanState{status: Status{Kind: KindWatching}}
		return
	}
	k.count(ctx, s, head, b, "the sent protect reverted (a race with a price move)")
}

// endsAt reads the end time from a decoded InCooldown(endsAt=N) refusal; 0 when there is none.
func endsAt(reason string) uint64 {
	i := strings.Index(reason, "endsAt=")
	if i < 0 {
		return 0
	}
	var n uint64
	for _, c := range reason[i+len("endsAt="):] {
		if c < '0' || c > '9' {
			break
		}
		n = n*10 + uint64(c-'0')
	}
	return n
}
