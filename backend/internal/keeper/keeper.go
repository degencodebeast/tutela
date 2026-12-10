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
	// SearchBudget is the wall time the cut search may run before it stops and sends the best passing share found (0: no
	// limit). One eth_call took 0.46 s on average and 3.5 s at worst on the fork; a third of the 60 s TWAP window is 20 s.
	SearchBudget time.Duration
	// DownAfter is the number of failed ticks in a row before the "RPC down" alert.
	DownAfter int
	// LowGasWei: an alert when the keeper's balance falls below it. Nil turns the check off.
	LowGasWei *big.Int
	// HeartbeatEvery is the least wall time between two heartbeats.
	HeartbeatEvery time.Duration
	// ScanRange bounds each log query of the rule scan.
	ScanRange uint64
	// ScanOverlap is how many blocks each scan reads again below its cursor, so a log that a node indexes late is still found.
	ScanOverlap uint64
	// IdleEvery is how often one chunk of the idle borrowers (known, rule not active) is read; a new hint is read at the next cycle.
	IdleEvery time.Duration
	// MaxIdle caps the idle borrowers: at the cap the rule scan stops, with an alert and no heartbeat. Nothing is skipped.
	MaxIdle int
	// ScanEvery is the least wall time between two rule scans once the first is complete (a new rule is seen at most this late). The
	// head and the loans are read every cycle; the logs are not needed that often.
	ScanEvery time.Duration
	// ScanBudget is the wall time one cycle may spend on the rule scan before it goes on with the loans it knows (0: no limit).
	ScanBudget time.Duration
	// LogAlertAfter is how long a failing rule scan lasts before the alert, once a first scan was complete.
	LogAlertAfter time.Duration
	// RuleOffLooks and RuleOffAfter: a loan is dropped only after its rule read inactive in this many looks over this many seconds of
	// block time (an active read resets it): one lagging answer right after a RuleSet must not lose the loan.
	RuleOffLooks int
	RuleOffAfter uint64
	// DropAfter is the block time, in seconds, that no node may know a sent transaction before it counts as dropped.
	DropAfter uint64
	// Debug logs a line for each cycle that is skipped because its block was already handled.
	Debug bool
	// CycleTimeout bounds one whole cycle (Run gives each Tick this long); 0 means no bound.
	CycleTimeout time.Duration
	// WaitBlocks is how many blocks a sent protect may stay without a receipt before the keeper looks again and replaces
	// or cancels it (default 100, about 20 s on Base: a block comes every 0.2 s).
	WaitBlocks uint64
	// MaxBumps is how many times one transaction's fee is raised before the stuck alert.
	MaxBumps int
}

// Block-time defaults. Base makes a block about every 0.2 s (measured), so a count of blocks is a short time.
const (
	// DefaultWaitBlocks is about 20 s on Base.
	DefaultWaitBlocks = 100
	// DefaultDropAfter is the block time, in seconds, that a sent transaction may be unknown to every node before it is called dropped.
	DefaultDropAfter = 10
	// DefaultScanRange is the most blocks one log query asks for.
	DefaultScanRange = 10_000
	// DefaultScanOverlap is how many blocks each scan reads again (about 13 s on Base).
	DefaultScanOverlap = 64
	// DefaultScanBudget is the wall time of one cycle that the rule scan may use.
	DefaultScanBudget = 10 * time.Second
)

// DefaultSettings are the starting values.
func DefaultSettings() Settings {
	return Settings{
		StuckAfter: 3, Backoff: 30, BackoffMax: 600, SettleWindow: 120, Recheck: 30,
		CutPercents: []int64{75, 70, 80}, SearchBudget: 20 * time.Second, DownAfter: 3,
		LowGasWei: new(big.Int).Div(big.NewInt(1e18), big.NewInt(100)), HeartbeatEvery: time.Minute, ScanRange: DefaultScanRange, ScanOverlap: DefaultScanOverlap, ScanEvery: 5 * time.Second, IdleEvery: 5 * time.Second, MaxIdle: 100_000, ScanBudget: DefaultScanBudget, LogAlertAfter: time.Minute, DropAfter: DefaultDropAfter, RuleOffLooks: 2, RuleOffAfter: 10,
		WaitBlocks: DefaultWaitBlocks, MaxBumps: 3, CycleTimeout: DefaultCycleTimeout,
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
	// planned is set in a cycle once one loan has a protect ready: the cycle sends only that one, so it sizes no other loan.
	planned      bool
	plannedFirst common.Address // the loan that is sent first
	chain        Chain
	set          Settings
	alerts       Alerter
	heartbeat    Heartbeater
	logf         func(format string, args ...any)
	now          func() time.Time

	scanned  uint64 // the last block the rule scan covered
	lastScan time.Time
	scanDone bool                        // the scan has reached the log node's head once since the start: only then is the set of rules complete
	off      map[common.Address]*offRead // watched loans whose rule reads inactive: looks and first block time
	// Every borrower a RuleSet log named is in watched (rule active, read every cycle, first and alone) or in idle (every other, read apart
	// in chunks). Nothing is ever forgotten: a move between the two is only a move.
	idle          map[common.Address]idleKind
	fresh         []common.Address // idle borrowers not read yet (newest last)
	ring          []common.Address // idle borrowers read at least once, read again round robin
	ringPos       int
	lastIdle      time.Time
	idleFailSince time.Time
	idleFailAlert bool
	idleFull      bool
	moved         map[common.Address]time.Time // when the last "moved to idle" line was logged for a loan
	alertAt       map[string]time.Time         // when an alert of a limited kind was last sent
	logNodeAlert  bool
	stuckAt       []time.Time // when the last protect-stuck alerts went out
	stuckHeld     bool
	held          map[common.Address]time.Time // loans whose protect-stuck alert the limit holds back (refreshed at each retry)
	alertWait     map[string]time.Time         // an alert whose delivery failed waits until then
	idleBad       map[common.Address]*idleBadRead
	unhealthy     map[common.Address]bool // loans that could not be checked or protected for a minute: no heartbeat
	idleLong      bool                    // the idle read has failed for a minute: no heartbeat
	scanLong      bool                    // the scan has failed or lagged long enough to count as failing: no heartbeat (whether or not an alert went out)
	scanning      bool                    // a scan was cut by the time budget and resumes where it stopped (no overlap)
	behindSince   time.Time
	scanFailing   bool // the last scan failed: one log line and one alert for the episode
	scanErr       error
	scanSince     time.Time
	scanRetryAt   time.Time
	scanBackoff   time.Duration
	scanAlerted   bool
	started       bool
	watched       map[common.Address]bool
	state         map[common.Address]*loanState
	lastHead      uint64
	failedTicks   int
	down          bool
	lowGas        bool
	lastBeat      time.Time
	lastBalance   time.Time
	inflight      *inflight
	out           outcome
	rechecking    bool // a recheck of an in-flight protect counts no failure toward N
	decisions     map[common.Address]string
	capAlerted    bool
	floorEpisode  bool // a clamp of the rule scan is under way: logged and alerted once, until a cycle needs none
	recovery      []*recovering
	recovered     bool
}

// outcome is what the last look at a loan decided. A pending protect is cancelled only on a recovered loan or a refusal
// from the guard itself; any other failure of a recheck leaves it pending.
type outcome int

const (
	outUnknown      outcome = iota // a read failed, or a revert that is not a guard error: nothing is decided
	outPlan                        // the loan needs protection and a call simulates
	outRecovered                   // the loan is at or above its trigger, or has no rule or no debt
	outGuardRefusal                // the guard itself refuses (a decoded guard error), or the borrower's guard is off
)

type loanState struct {
	stuckSent   bool   // the stuck alert went out (set only when alert() says so); s.stuck stays for the back-off
	stuckAlert  Alert  // the alert to send again until it goes out
	failSince   uint64 // block time of the first look in a row that could not check the loan (0: none); failing for a minute is loud
	failAlerted bool
	sendSince   uint64 // the same for the send of a ready protect
	sendAlerted bool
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
		watched: map[common.Address]bool{}, off: map[common.Address]*offRead{}, idle: map[common.Address]idleKind{}, unhealthy: map[common.Address]bool{}, alertWait: map[string]time.Time{}, held: map[common.Address]time.Time{}, idleBad: map[common.Address]*idleBadRead{}, moved: map[common.Address]time.Time{}, alertAt: map[string]time.Time{}, state: map[common.Address]*loanState{}, decisions: map[common.Address]string{}}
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
	if k.started && head.Number == k.lastHead && !k.scanBehind() {
		if k.set.Debug {
			k.logf("cycle skipped: block %d was already handled", head.Number)
		}
		return nil
	}
	if !k.recovered {
		k.recover(ctx)
	}
	if k.busy() {
		// One protect is in flight (or a restart cancel): read its receipt once, never wait, and send nothing above it.
		why := k.busyWhy() // before advance: it may clear the in-flight protect
		k.advance(ctx, head)
		k.logBusy(head, why)
		k.lastHead, k.started = head.Number, true
		k.healthy(ctx)
		return nil
	}
	// A failed or unfinished rule scan never stops the cycle: the loans already known are still read and protected.
	scanErr := k.syncRules(ctx, head)
	borrowers := k.Watched()
	var loans []LoanRead
	if len(borrowers) > 0 {
		if loans, err = k.chain.Loans(ctx, borrowers); err != nil {
			return k.readFailed(ctx, "loans", err)
		}
	}
	k.protectLoans(ctx, head, loans)
	// The idle borrowers are read apart, after the watched loans are handled: a failure here never touches a watched loan.
	promoted, idleRead, idleErr := k.readIdle(ctx, head)
	if len(promoted) > 0 && !k.busy() {
		k.protectLoans(ctx, head, promoted) // a loan that reads active is handled in this cycle too, when no protect is in flight
	}
	if idleErr != nil {
		if len(k.watched) == 0 {
			return k.readFailed(ctx, "idle loans", idleErr) // nothing watched and the read fails: a failed cycle, never a quiet nil
		}
		k.idleFailed(ctx, idleErr)
	} else if idleRead && !k.idleFailSince.IsZero() { // only a successful idle read ends the episode
		k.idleFailSince, k.idleFailAlert, k.idleLong = time.Time{}, false, false
		k.logf("the idle loans are readable again")
	}
	k.lastHead, k.started = head.Number, true
	k.healthy(ctx)
	if scanErr != nil && !k.scanDone {
		return scanErr // no complete scan yet: never a quiet "nothing to do"
	}
	return nil
}

// lookFailed notes a look that could not check or protect a loan (a read, a preview, a simulation, a size search, an empty revert). A run of
// them for a minute of block time ends the heartbeat and sends one alert for the loan: never a quiet "trying again next block" for ever.
func (k *Keeper) lookFailed(ctx context.Context, head Head, b common.Address) {
	s := k.st(b)
	if s.failSince == 0 {
		s.failSince = max(head.Time, 1)
	}
	if head.Time >= s.failSince+60 {
		k.unhealthy[b] = true
		if !s.failAlerted {
			s.failAlerted = k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("The keeper has not been able to check or protect %s for a minute (reads or simulations fail). This loan may be unprotected. It keeps trying.", b.Hex())})
		}
	}
}

func (k *Keeper) lookOK(b common.Address) {
	if s, ok := k.state[b]; ok {
		s.failSince, s.failAlerted = 0, false
	}
	delete(k.unhealthy, b)
}

// protectLoans decides what each loan needs and sends the protect of the one with the lowest health factor.
func (k *Keeper) protectLoans(ctx context.Context, head Head, loans []LoanRead) {
	var plans []*sendPlan
	var par *Params
	// One protect goes out per cycle, the one with the lowest health factor. Taking the loans in that order, the first plan
	// found is the one to send, so the size searches of the others (up to a minute each on a slow node) are not run now.
	k.planned = false
	for _, lr := range lowestHealthFirst(loans) {
		p, err := k.handle(ctx, head, lr, &par)
		if err != nil {
			k.logf("loan %s: read failed, trying again next block: %v", lr.Borrower.Hex(), err)
			k.lookFailed(ctx, head, lr.Borrower)
			continue
		}
		if k.out != outUnknown {
			k.lookOK(lr.Borrower) // a look that decided something ends the run of failures
		}
		if p != nil {
			plans = append(plans, p)
			if !k.planned {
				k.planned, k.plannedFirst = true, p.borrower
			}
		}
	}
	k.sendFirst(ctx, head, plans)
	k.planned = false
	k.logDecisions(head, loans)
}

// lowestHealthFirst is the loans by ascending health factor; a loan whose read failed goes last. The input is not changed.
func lowestHealthFirst(loans []LoanRead) []LoanRead {
	out := append([]LoanRead(nil), loans...)
	sort.SliceStable(out, func(i, j int) bool {
		a, b := out[i], out[j]
		if !a.ReadOK || a.HealthFactor == nil || !b.ReadOK || b.HealthFactor == nil {
			return a.ReadOK && a.HealthFactor != nil && !(b.ReadOK && b.HealthFactor != nil)
		}
		return a.HealthFactor.Cmp(b.HealthFactor) < 0
	})
	return out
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
// inflightStuck says whether the transaction in flight has used up its bumps (or its cost cap): its alert went out, and nothing can be
// protected until it clears.
func (k *Keeper) inflightStuck() bool {
	if k.inflight != nil && (k.inflight.alerted || k.inflight.long) {
		return true
	}
	for _, r := range k.recovery {
		if r.long {
			return true
		}
	}
	return false
}

func (k *Keeper) healthy(ctx context.Context) {
	k.failedTicks = 0
	if k.down {
		k.down = false
		k.alert(ctx, Alert{Kind: AlertRPCUp, Text: "The keeper reaches the RPC again."})
	}
	if k.set.LowGasWei != nil && (k.lastBalance.IsZero() || k.now().Sub(k.lastBalance) >= k.set.HeartbeatEvery) { // one read a minute, not one a cycle
		k.lastBalance = k.now()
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
	if k.heartbeat != nil && k.scanDone && !k.scanLong && !k.idleFull && !k.idleLong && len(k.unhealthy) == 0 && !k.inflightStuck() && (k.lastBeat.IsZero() || k.now().Sub(k.lastBeat) >= k.set.HeartbeatEvery) {
		if err := k.heartbeat.Beat(ctx); err != nil {
			k.logf("heartbeat failed: %v", err)
		} else {
			k.lastBeat = k.now()
		}
	}
}

// limitedAlerts are the kinds that may flap: at most one of each in 10 minutes.
var limitedAlerts = map[string]bool{AlertLogsDown: true, AlertLogsUp: true, AlertLogNodeDown: true, AlertLogNodeUp: true, AlertIdleDown: true, AlertIdleFull: true, AlertStuckSummary: true}

// summarizeHeld sends one summary alert per 10 minutes for the loans whose protect-stuck alert the limit holds back, so a flood never hides that
// more loans wait. It counts as sent only when delivered (alert() says so).
func (k *Keeper) summarizeHeld(ctx context.Context, now time.Time) {
	var list []string
	for b, t := range k.held {
		if now.Sub(t) > time.Minute {
			delete(k.held, b) // not retried lately: the loan recovered
			continue
		}
		list = append(list, b.Hex())
	}
	if len(list) == 0 {
		return
	}
	sort.Strings(list)
	n := len(list)
	if len(list) > 10 {
		list = list[:10]
	}
	noun := "loans"
	if n == 1 {
		noun = "loan"
	}
	k.alert(ctx, Alert{Kind: AlertStuckSummary, Text: fmt.Sprintf("%d more %s cannot be protected (their protect-stuck alerts are held back by the limit of %d in 10 minutes): %s", n, noun, protectStuckLimit, strings.Join(list, ", "))})
}

// protectStuckLimit is the most protect-stuck alerts in 10 minutes: many odd loans cannot flood. Held-back ones are tried again.
const protectStuckLimit = 5

// alert sends an alert and says whether it went out: false when a limit held it back or the webhook failed (it is tried again after 30 s). A
// caller that keeps a "sent" flag sets it only on true. One post takes at most 3 s, so a hung webhook never holds a send for long.
func (k *Keeper) alert(ctx context.Context, a Alert) bool {
	now := k.now()
	if t, ok := k.alertWait[a.Kind]; ok && now.Before(t) {
		return false
	}
	if limitedAlerts[a.Kind] {
		if t, ok := k.alertAt[a.Kind]; ok && now.Sub(t) < 10*time.Minute {
			return false
		}
		k.alertAt[a.Kind] = now
	}
	if a.Kind == AlertProtectStuck {
		recent := k.stuckAt[:0]
		for _, t := range k.stuckAt {
			if now.Sub(t) < 10*time.Minute {
				recent = append(recent, t)
			}
		}
		k.stuckAt = recent
		if len(k.stuckAt) >= protectStuckLimit {
			if !k.stuckHeld {
				k.stuckHeld = true
				k.logf("protect-stuck alerts are limited to %d in 10 minutes; the others wait and are sent later", protectStuckLimit)
			}
			k.held[a.Borrower] = now
			k.summarizeHeld(ctx, now)
			return false
		}
		k.stuckHeld = false
		delete(k.held, a.Borrower)
		k.stuckAt = append(k.stuckAt, now)
	}
	k.logf("ALERT %s: %s", a.Kind, a.Text)
	if k.alerts == nil {
		return true
	}
	actx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 3*time.Second) // a cycle that ended at its timeout still delivers
	defer cancel()
	if err := k.alerts.Alert(actx, a); err != nil {
		k.logf("alert not delivered: %v; trying again in 30 s", err)
		delete(k.alertAt, a.Kind)
		if a.Kind == AlertProtectStuck && len(k.stuckAt) > 0 {
			k.stuckAt = k.stuckAt[:len(k.stuckAt)-1]
		}
		k.alertWait[a.Kind] = now.Add(30 * time.Second)
		return false
	}
	return true
}

// idleBadRead tracks an idle borrower whose read is not OK, like a watched loan's: a minute of it is loud.
type idleBadRead struct {
	since   uint64
	alerted bool
}

type idleKind int8

const (
	idleFresh idleKind = iota + 1 // not read yet
	idleRing                      // read, and read again in turn
)

// offRead counts the looks in which a watched loan's rule read inactive.
type offRead struct {
	looks int
	since uint64
}

const (
	idleChunk = 200 // borrowers in one idle read: one eth_call
	idleShare = 100 // of them, the most that new ones may take while old ones wait
)

// addRule records a RuleSet log: the borrower is watched, or idle. It is idempotent. isNew: the log is above the scan cursor (not a
// re-read of the overlap), so an idle borrower that is read in turn is read next. false: the idle set is full.
func (k *Keeper) addRule(b common.Address, isNew bool) bool {
	if k.watched[b] {
		return true
	}
	switch k.idle[b] {
	case 0:
		if len(k.idle) >= k.set.MaxIdle {
			return false
		}
		k.idle[b] = idleFresh
		k.fresh = append(k.fresh, b)
	case idleRing:
		if isNew {
			k.idle[b] = idleFresh
			k.fresh = append(k.fresh, b)
		}
	}
	return true
}

// moveToIdle makes a watched loan idle: only a move, it heals when its rule reads active. One log line, and not again within a minute.
func (k *Keeper) moveToIdle(b common.Address, why string) {
	delete(k.watched, b)
	delete(k.state, b)
	delete(k.off, b)
	delete(k.unhealthy, b)
	if k.idle[b] == 0 {
		k.idle[b] = idleFresh
		k.fresh = append(k.fresh, b)
	}
	if t, ok := k.moved[b]; !ok || k.now().Sub(t) >= time.Minute {
		k.moved[b] = k.now()
		k.logf("loan %s: %s; the keeper reads it apart until its rule reads active again", b.Hex(), why)
	}
}

// pickIdle chooses the next chunk: the newest ones first, with a fair share left for the old ones (round robin).
func (k *Keeper) pickIdle() (chunk, fromFresh []common.Address, ringPos int) {
	freshMax := idleChunk
	if len(k.ring) > 0 {
		freshMax = idleChunk - idleShare
	}
	taken := map[common.Address]bool{}
	for i := len(k.fresh) - 1; i >= 0 && len(fromFresh) < freshMax; i-- {
		b := k.fresh[i]
		if k.idle[b] == idleFresh && !taken[b] {
			taken[b] = true
			fromFresh = append(fromFresh, b)
		}
	}
	chunk = append(chunk, fromFresh...)
	ringPos = k.ringPos
	for n := 0; n < len(k.ring) && len(chunk) < idleChunk; n++ {
		b := k.ring[ringPos%len(k.ring)]
		ringPos++
		if k.idle[b] == idleRing && !taken[b] {
			taken[b] = true
			chunk = append(chunk, b)
		}
	}
	return chunk, fromFresh, ringPos
}

// readIdle reads one chunk of the idle borrowers on the main node (one eth_call), every IdleEvery or at the next cycle after a new
// hint. An active read moves the borrower to the watched loans at once; it is returned to be handled now.
func (k *Keeper) readIdle(ctx context.Context, head Head) (promoted []LoanRead, read bool, err error) {
	if len(k.idle) == 0 {
		return nil, false, nil
	}
	if len(k.fresh) == 0 && !k.lastIdle.IsZero() && k.now().Sub(k.lastIdle) < k.set.IdleEvery {
		return nil, false, nil
	}
	k.lastIdle = k.now()
	chunk, fromFresh, ringPos := k.pickIdle()
	if len(chunk) == 0 {
		return nil, false, nil
	}
	loans, err := k.chain.Loans(ctx, chunk)
	if err != nil {
		return nil, true, err
	}
	took := map[common.Address]bool{}
	for _, b := range fromFresh {
		took[b] = true
		k.idle[b] = idleRing
		k.ring = append(k.ring, b)
	}
	kept := k.fresh[:0]
	for _, b := range k.fresh {
		if k.idle[b] == idleFresh && !took[b] {
			kept = append(kept, b)
		}
	}
	k.fresh, k.ringPos = kept, ringPos
	if len(k.ring) > 2*len(k.idle)+1000 { // forget the stale entries of the ring
		live := k.ring[:0]
		for _, b := range k.ring {
			if k.idle[b] == idleRing {
				live = append(live, b)
			}
		}
		k.ring, k.ringPos = live, 0
	}
	for _, lr := range loans {
		if !lr.ReadOK {
			k.idleUnreadable(ctx, head, lr.Borrower)
		} else {
			delete(k.idleBad, lr.Borrower)
			delete(k.unhealthy, lr.Borrower)
		}
		if lr.ReadOK && lr.Active {
			delete(k.idle, lr.Borrower)
			k.watched[lr.Borrower] = true
			promoted = append(promoted, lr)
		}
	}
	return promoted, true, nil
}

// idleUnreadable: an idle borrower whose account read is not OK gets the same rule as a watched loan: a minute of it is one alert and no heartbeat.
func (k *Keeper) idleUnreadable(ctx context.Context, head Head, b common.Address) {
	o := k.idleBad[b]
	if o == nil {
		o = &idleBadRead{since: max(head.Time, 1)}
		k.idleBad[b] = o
	}
	if head.Time >= o.since+60 {
		k.unhealthy[b] = true
		if !o.alerted {
			o.alerted = k.alert(ctx, Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("The keeper cannot read the account of %s, which a rule log names (for a minute). It may have an active rule it cannot protect. It keeps trying.", b.Hex())})
		}
	}
}

// idleFailed: the idle read failed while loans are watched: they are not touched. One log line, and an alert if it lasts 60 s.
func (k *Keeper) idleFailed(ctx context.Context, err error) {
	if k.idleFailSince.IsZero() {
		k.idleFailSince = k.now()
		k.logf("cannot read the idle loans: %v; the %d watched loan(s) are not affected", err, len(k.watched))
	}
	if !k.idleFailAlert && k.now().Sub(k.idleFailSince) >= time.Minute {
		k.idleLong = true
		k.idleFailAlert = k.alert(ctx, Alert{Kind: AlertIdleDown, Text: fmt.Sprintf("The keeper cannot read the loans that are not watched (their rule is not active, or not known to be). The %d loan(s) it watches are protected as before.", len(k.watched))})
	}
}

// scanBehind says whether the rule scan still has work after the head did not move: it has not finished, or it is failing and
// waits for a retry.
func (k *Keeper) scanBehind() bool { return !k.scanDone || k.scanFailing || k.scanning }

// syncRules reads the guard's RuleSet and Revoked events since the last scan, from the deploy block on a fresh start, so a
// restart finds every active rule. It never returns before the cycle can go on with the rules it knows: an error is logged
// and alerted here (once for an episode), kept for the next try with a back-off, and returned only so that Tick can report
// a start with no complete scan. Each scan reads again ScanOverlap blocks below its cursor, and the cursor never passes the
// head of the node that answered the last query (the chain reports how far it read).
func (k *Keeper) syncRules(ctx context.Context, head Head) error {
	if k.idleFull && len(k.idle) >= k.set.MaxIdle {
		return nil // the idle set is full: the scan waits, with its alert
	}
	k.idleFull = false
	if k.scanFailing && k.now().Before(k.scanRetryAt) {
		return k.scanErr
	}
	if k.scanDone && !k.scanFailing && !k.scanning && k.set.ScanEvery > 0 && !k.lastScan.IsZero() && k.now().Sub(k.lastScan) < k.set.ScanEvery {
		return nil // scanned a moment ago
	}
	k.lastScan = k.now()
	floor := k.chain.DeployBlock() // the scan never asks for a block below the guard's deploy block
	from := k.scanned + 1
	if k.scanned == 0 { // nothing scanned yet: start at the deploy block, whatever happened in earlier cycles
		from = floor
	}
	if from < floor {
		if !k.floorEpisode {
			k.floorEpisode = true
			k.logf("the rule scan was about to start at block %d, below the guard's deploy block %d; starting at %d", from, floor, floor)
			k.alert(ctx, Alert{Kind: AlertProtectStuck, Text: fmt.Sprintf("The keeper's rule scan computed a start at block %d, below the guard's deploy block %d. It starts at the deploy block.", from, floor)})
		}
		from = floor
	} else {
		k.floorEpisode = false
	}
	if k.scanned > 0 && k.set.ScanOverlap > 0 && !k.scanning { // once per full scan, read the last blocks again: a late log is found, an old one is applied once
		if from > floor+k.set.ScanOverlap {
			from -= k.set.ScanOverlap
		} else {
			from = floor
		}
	}
	started := k.now()
	span := max(k.set.ScanRange, 1)
	reached, first := from > head.Number, true
	for from <= head.Number {
		if !first && k.set.ScanBudget > 0 && k.now().Sub(started) >= k.set.ScanBudget {
			k.logf("the rule scan read up to block %d of %d; the cycle goes on with %d known rule(s) and the scan goes on next cycle", k.scanned, head.Number, len(k.watched))
			k.scanning = true
			break
		}
		wasFirst := first
		first = false
		to := head.Number
		if span <= head.Number-from { // from <= head: no overflow, whatever the range
			to = from + span - 1
		}
		rctx, release := ctx, func() {}
		if !wasFirst && k.set.ScanBudget > 0 {
			rctx, release = context.WithDeadline(ctx, started.Add(k.set.ScanBudget)) // the budget holds inside the read too
		}
		events, covered, err := k.chain.RuleEvents(rctx, from, to)
		cut := rctx.Err() != nil && ctx.Err() == nil
		release()
		if err != nil && cut {
			k.logf("the rule scan read up to block %d of %d; the budget ended inside a read; the scan goes on next cycle", k.scanned, head.Number)
			k.scanning = true
			break
		}
		if err != nil {
			k.scanFailed(ctx, err)
			return err
		}
		full := false
		for _, e := range events {
			// A RuleSet adds its borrower (idempotent). A Revoked does nothing: ruleOf on the main node decides.
			if !e.Revoked && !k.addRule(e.Borrower, e.Block > k.scanned) {
				full = true
			}
		}
		if full { // the cursor stays: nothing is skipped
			if !k.idleFull {
				k.idleFull = true
				k.logf("%d idle borrowers: the cap is reached; the rule scan stops here", len(k.idle))
				k.alert(ctx, Alert{Kind: AlertIdleFull, Text: fmt.Sprintf("The keeper knows %d borrowers that are not watched, the most it keeps. The rule scan stops at block %d. The loans it watches are protected as before.", len(k.idle), k.scanned)})
			}
			return nil
		}
		if covered < from { // the node that answered has nothing at or above from: it is at its head
			reached = true
			break
		}
		k.scanned = max(k.scanned, covered)
		from = covered + 1
		reached = from > head.Number
	}
	if reached {
		k.scanning, k.behindSince = false, time.Time{}
		if !k.scanFailing {
			k.scanLong = false
			if k.scanAlerted {
				k.scanAlerted = false
				k.alert(ctx, Alert{Kind: AlertLogsUp, Text: "The keeper's rule scan is near the head again."})
			}
		}
		if !k.scanDone {
			k.logf("the first rule scan is complete up to block %d: %d rule(s) are active", k.scanned, len(k.watched))
		}
		k.scanDone = true
	}
	if !reached { // a scan far from the head for LogAlertAfter counts as failing: an alert, and no heartbeat
		if k.behindSince.IsZero() {
			k.behindSince = k.now()
		} else if k.now().Sub(k.behindSince) >= k.set.LogAlertAfter {
			k.scanLong = true
			if !k.scanAlerted {
				k.scanAlerted = k.alert(ctx, Alert{Kind: AlertLogsDown, Text: fmt.Sprintf("The keeper's rule scan is not keeping up: it is at block %d of %d. This is not \"no rules\": new rules may not be seen. It protects the %d loan(s) it knows.", k.scanned, head.Number, len(k.watched))})
			}
		}
	}
	if w, ok := k.chain.(interface{ LogNodesDown(time.Duration) bool }); ok {
		switch down := w.LogNodesDown(k.set.LogAlertAfter); {
		case down && !k.logNodeAlert:
			k.logf("the log node has failed for over %s; the main node answers the log queries", k.set.LogAlertAfter)
			k.logNodeAlert = k.alert(ctx, Alert{Kind: AlertLogNodeDown, Text: "The keeper's log node has failed for over a minute. The main node still answers the log queries, so no rule is missed, but it carries that load."})
		case !down && k.logNodeAlert:
			k.logNodeAlert = false
			k.alert(ctx, Alert{Kind: AlertLogNodeUp, Text: "The keeper's log node answers again."})
		}
	}
	k.scanOK(ctx)
	return nil
}

// scanFailed logs the failure once for the episode, alerts at once on a start with no complete scan (and after
// LogAlertAfter otherwise), and sets the next try with a doubling back-off from 1 s to 30 s.
func (k *Keeper) scanFailed(ctx context.Context, err error) {
	now := k.now()
	k.scanErr = err
	if !k.scanFailing {
		k.scanFailing, k.scanSince, k.scanBackoff = true, now, time.Second
		if k.scanDone {
			k.logf("cannot read the rule logs: %v; the keeper goes on with the %d rule(s) it knows and tries again", err, len(k.watched))
		} else {
			k.logf("cannot read the rule logs: %v; no complete rule scan yet, so no loan is known and the keeper is not healthy", err)
		}
	} else {
		k.scanBackoff = min(k.scanBackoff*2, 30*time.Second)
	}
	k.scanRetryAt = now.Add(k.scanBackoff)
	if !k.scanDone || now.Sub(k.scanSince) >= k.set.LogAlertAfter {
		k.scanLong = true
	}
	if k.scanLong && !k.scanAlerted {
		why := "cannot read the guard's rule logs"
		if errors.Is(err, ErrLogBehind) {
			why = "reads rule logs only from nodes that are behind the main node"
		}
		text := fmt.Sprintf("The keeper %s. This is not \"no rules\": new rules are not seen. It protects the %d loan(s) it already knows and keeps trying.", why, len(k.watched))
		if !k.scanDone {
			text = fmt.Sprintf("The keeper %s and has no complete rule scan. This is not \"no rules\": it may not know every loan. It protects the %d it has found and keeps trying.", why, len(k.watched))
		}
		k.scanAlerted = k.alert(ctx, Alert{Kind: AlertLogsDown, Text: text})
	}
}

// scanOK ends a failure episode.
func (k *Keeper) scanOK(ctx context.Context) {
	if !k.scanFailing {
		return
	}
	k.scanFailing, k.scanErr, k.scanBackoff = false, nil, 0
	if k.behindSince.IsZero() {
		k.scanLong = false
	}
	k.logf("the rule logs are readable again")
	if k.scanAlerted && k.behindSince.IsZero() {
		k.scanAlerted = false
		k.alert(ctx, Alert{Kind: AlertLogsUp, Text: "The keeper reads the guard's rule logs again."})
	}
}

type sendPlan struct {
	borrower common.Address
	zeroTip  bool
	maxRepay *big.Int
	hf       *big.Int // the loan's health factor, to pick the lowest first
	// restToWallet: the guard's preview says the unsold rest goes to the borrower's wallet (a frozen guarded stock).
	restToWallet bool
}

// restNote is the text a decision or send line adds for a plan whose unsold rest goes to the borrower's wallet.
func (p *sendPlan) restNote() string {
	if !p.restToWallet {
		return ""
	}
	return "; the guarded stock is frozen: the unsold rest goes to the borrower's wallet"
}

// handle decides what one watched loan needs in this block. It returns a send plan only for a simulated call that passed.
func (k *Keeper) handle(ctx context.Context, head Head, lr LoanRead, par **Params) (*sendPlan, error) {
	b := lr.Borrower
	k.out = outUnknown
	if !lr.ReadOK {
		k.decide(b, outUnknown, "the batched read failed for this loan; trying again next block")
		return nil, errors.New("the batched read failed for this loan")
	}
	if !lr.Active {
		// One inactive answer can lag a node behind the RuleSet that made the loan: it is dropped only after RuleOffLooks looks over
		// RuleOffAfter seconds of block time (an active read resets the count).
		o := k.off[b]
		if o == nil {
			o = &offRead{since: head.Time}
			k.off[b] = o
		}
		o.looks++
		if o.looks < k.set.RuleOffLooks || head.Time-min(head.Time, o.since) < k.set.RuleOffAfter {
			k.decide(b, outUnknown, "its rule reads off; looking again before it stops watching")
			return nil, nil
		}
		k.moveToIdle(b, "its rule reads off")
		k.decide(b, outRecovered, "its rule reads off; read apart now")
		return nil, nil
	}
	delete(k.off, b)
	if !lr.HasLoan {
		k.decide(b, outRecovered, "no debt")
		return nil, nil
	}
	s := k.st(b)
	if lr.HealthFactor.Cmp(lr.Trigger) >= 0 {
		if s.stuck || s.status.Kind == KindNeedsYou || s.status.Kind == KindStoppedByUser {
			k.logf("loan %s: %s cleared, the health factor is at or above the trigger", b.Hex(), s.status.Kind)
		}
		*s = loanState{status: Status{Kind: KindWatching}}
		k.decide(b, outRecovered, "above its trigger; nothing to do")
		return nil, nil
	}
	if s.stuck && !s.stuckSent { // the alert has not gone out (a failed post, or the limit): try again at every look, back-off or not
		s.stuckSent = k.alert(ctx, s.stuckAlert)
	}
	if head.Time < s.status.WakeAt {
		k.decide(b, outGuardRefusal, "%s: %s, waiting until block time %d", s.status.Kind, s.status.Detail, s.status.WakeAt)
		return nil, nil
	}
	br, err := k.chain.Borrower(ctx, b)
	if err != nil {
		k.decide(b, outUnknown, "cannot read the borrower's guard state: %v; trying again next block", err)
		return nil, err
	}
	if k.borrowerCause(s, head, b, br) {
		k.decide(b, outGuardRefusal, "%s: %s", s.status.Kind, s.status.Detail)
		return nil, nil
	}
	if *par == nil {
		p, err := k.chain.Params(ctx)
		if err != nil {
			k.decide(b, outUnknown, "cannot read the guard's limits: %v; trying again next block", err)
			return nil, err
		}
		*par = &p
	}
	p := *par
	left := br.BudgetLeft
	if head.Time < br.Budget.CooldownEnds {
		k.wait(s, b, br.Budget.CooldownEnds, "in the full cooldown")
		k.decide(b, outGuardRefusal, "waiting, in the full cooldown until block time %d", br.Budget.CooldownEnds)
		return nil, nil
	}
	windowEnd := br.Budget.WindowStart + p.BudgetWindow
	if left.Sign() == 0 {
		k.wait(s, b, max(windowEnd, head.Time+1), "the window's repay budget is used")
		k.decide(b, outGuardRefusal, "waiting, the window's repay budget is used until block time %d", windowEnd)
		return nil, nil
	}
	plan, err := k.size(ctx, head, s, b, br, p, left, windowEnd)
	if err != nil {
		k.decide(b, outUnknown, "cannot size a protect: %v; trying again next block", err)
		return nil, err
	}
	if plan != nil {
		plan.hf = lr.HealthFactor
		k.decide(b, outPlan, "protect ready (repay up to %s units, zero tip %v)%s", plan.maxRepay, plan.zeroTip, plan.restNote())
	}
	return plan, nil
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
	s.stuck, s.stuckSent, s.settleSince, s.backoff = false, false, 0, 0
	s.status = Status{Kind: kind, Detail: detail, WakeAt: head.Time + k.set.Recheck}
	return true
}

func (k *Keeper) wait(s *loanState, b common.Address, until uint64, why string) {
	if s.status.Kind != KindWaiting || s.status.Detail != why {
		k.logf("loan %s: waiting, %s, until block time %d (not a failure)", b.Hex(), why, until)
	}
	s.status = Status{Kind: KindWaiting, Detail: why, WakeAt: until, Failures: s.status.Failures}
}

// MaxSizeTries is the most simulations the bisection runs after the uncut one (the share checks that follow add at most
// len(CutPercents) more). Each is one eth_call; the fork measure of
// the time per call, and why this many fit inside the TWAP window, is in FORK_FACTS.md.
const MaxSizeTries = 20

var sizeCauses = map[string]bool{"Oversell": true, "SaleShort": true}

// size finds the call to send. First the uncut size (the guard's own repay, held to the budget left), which keeps the
// minimum tip. Only if that fails for size does it search for the largest passing size by simulation (eth_call) alone;
// Send and Replace come after size returns.
func (k *Keeper) size(ctx context.Context, head Head, s *loanState, b common.Address, br BorrowerRead, p *Params, left *big.Int, windowEnd uint64) (*sendPlan, error) {
	if k.planned {
		k.decide(b, outUnknown, "not sized this block: waits behind loan %s (one protect in flight per keeper account)", k.plannedFirst.Hex())
		k.logf("loan %s: waits behind loan %s (one protect in flight per keeper account); its size is searched after that protect", b.Hex(), k.plannedFirst.Hex())
		return nil, nil
	}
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
		return &sendPlan{b, zero, left, nil, plan.RestToWallet}, nil
	}
	if !sizeCauses[sim.Name] {
		return k.refused(s, head, b, br, p, left, windowEnd, sim), nil
	}
	// Binary search for the largest passing size between the last refused size (the uncut repay) and the last passing size (none yet: 0), by simulation
	// only. No size under MIN_REPAY is tried, and a try that the guard refuses for another cause ends the search.
	refusedAt, passAt := new(big.Int).Set(plan.Repay), new(big.Int)
	last := sim
	tries, started := 0, time.Now()
	for ; tries < MaxSizeTries && refusedAt.Cmp(p.MinRepay) > 0; tries++ {
		if k.set.SearchBudget > 0 && passAt.Sign() > 0 && time.Since(started) > k.set.SearchBudget {
			break // a slow node: send the best passing size found, not a finer one that the market may leave
		}
		if new(big.Int).Sub(refusedAt, passAt).Cmp(p.MinRepay) <= 0 {
			break // closer than one minimum repay: finer than the guard's own smallest step
		}
		mid := new(big.Int).Rsh(new(big.Int).Add(refusedAt, passAt), 1)
		if mid.Cmp(p.MinRepay) < 0 {
			mid.Set(p.MinRepay)
		}
		r, err := k.chain.Simulate(ctx, b, zero, mid)
		if err != nil {
			return nil, err
		}
		if r.OK {
			passAt = mid
			continue
		}
		if !sizeCauses[r.Name] {
			return k.refused(s, head, b, br, p, left, windowEnd, r), nil
		}
		refusedAt, last = mid, r
	}
	if passAt.Sign() == 0 {
		return k.settling(ctx, s, head, b, last.Reason), nil
	}
	// The call is a share of that largest size (70 to 80%), so a small move of the pool between this read and the mined
	// send does not oversell it. The first share that passes is sent.
	largest := passAt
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
	for _, c := range cands {
		r, err := k.chain.Simulate(ctx, b, zero, c)
		if err != nil {
			return nil, err
		}
		if r.OK {
			s.settleSince = 0
			k.logf("loan %s: the uncut size does not sell; the largest passing size is %s of repay units after %d tries; sending %s", b.Hex(), largest, tries, c)
			return &sendPlan{b, zero, c, nil, plan.RestToWallet}, nil
		}
		last = r
	}
	return k.refused(s, head, b, br, p, left, windowEnd, last), nil
}

// refused sorts a refusal by cause: a wait, an empty-data read failure, a recovered loan, or a counted failure.
func (k *Keeper) refused(s *loanState, head Head, b common.Address, br BorrowerRead, p *Params, left *big.Int, windowEnd uint64, res loan.SimResult) *sendPlan {
	switch {
	case res.Empty:
		k.decide(b, outUnknown, "the call reverted with no error data: a read failure, not a guard refusal; trying again next block")
		k.logf("loan %s: the call reverted with no error data; a read failure, not a guard refusal; trying again next block", b.Hex())
		k.lookFailed(context.Background(), head, b)
	case res.Name == "WindowBudgetUsed":
		k.decide(b, outGuardRefusal, "refused: %s; waiting", res.Reason)
		k.wait(s, b, max(windowEnd, head.Time+1), "the window's repay budget is used")
	case res.Name == "InCooldown":
		k.decide(b, outGuardRefusal, "refused: %s; waiting", res.Reason)
		k.wait(s, b, max(br.Budget.CooldownEnds, endsAt(res.Reason), head.Time+1), "in the full cooldown")
	case res.Name == "HealthAboveTrigger":
		k.decide(b, outRecovered, "the guard says the health factor is at or above the trigger")
		k.logf("loan %s: the guard says the health factor is at or above the trigger now; nothing to protect", b.Hex())
		*s = loanState{status: Status{Kind: KindWatching}}
	case res.Name == "RuleOff":
		k.decide(b, outRecovered, "the guard says there is no rule on")
		k.moveToIdle(b, "the guard says there is no rule on")
	case res.Name == "RepayBelowMinimum" && left.Cmp(p.MinRepay) < 0:
		k.decide(b, outGuardRefusal, "the budget left is under the minimum repay; waiting for the next window")
		k.wait(s, b, max(windowEnd, head.Time+1), "the budget left is under the minimum repay; waiting for the next window")
	default:
		if guardError(res.Name) {
			k.decide(b, outGuardRefusal, "refused: %s", res.Reason)
		} else {
			k.decide(b, outUnknown, "the call fails for a reason that is not a guard error: %s", res.Reason)
		}
		k.count(context.Background(), s, head, b, res.Reason)
	}
	return nil
}

// settling is the jump wait: the floor is above the pool price at every size. It shows "Waiting for prices to
// settle" and does not count for SettleWindow seconds; after that it counts like any market cause.
func (k *Keeper) settling(ctx context.Context, s *loanState, head Head, b common.Address, reason string) *sendPlan {
	k.decide(b, outGuardRefusal, "waiting for prices to settle: %s", reason)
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
	if k.rechecking {
		k.logf("loan %s: the recheck of the pending protect fails (not counted): %s", b.Hex(), reason)
		return
	}
	failures := s.status.Failures + 1
	s.status = Status{Kind: KindWatching, Detail: reason, Failures: failures}
	k.logf("loan %s: protect failed (%d of %d): %s", b.Hex(), failures, k.set.StuckAfter, reason)
	if failures < k.set.StuckAfter {
		return
	}
	if !s.stuck {
		s.stuck = true
		s.backoff = k.set.Backoff
		s.stuckAlert = Alert{Kind: AlertProtectStuck, Borrower: b, Text: fmt.Sprintf("Protect is stuck for %s after %d failures: %s", b.Hex(), failures, reason)}
		s.stuckSent = k.alert(ctx, s.stuckAlert)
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

// decide records the outcome and the one decision line this cycle gives a loan.
func (k *Keeper) decide(b common.Address, o outcome, format string, args ...any) {
	k.out = o
	k.decisions[b] = fmt.Sprintf(format, args...)
}

// guardError says whether a refusal name is a decoded error of the guard (a custom error), not a plain revert string, an
// unknown selector or an empty revert.
func guardError(name string) bool { return name != "" && name != "unknown" && name != "Error" }

// logDecisions writes the one decision line of each watched loan for this cycle: no loan is ever left without a line.
func (k *Keeper) logDecisions(head Head, loans []LoanRead) {
	for _, lr := range loans {
		d := k.decisions[lr.Borrower]
		if d == "" {
			d = "no decision"
		}
		hf, trig := "-", "-"
		if lr.ReadOK && lr.HasLoan && lr.HealthFactor != nil && lr.Trigger != nil {
			hf, trig = loan.FormatHealthFactor(lr.HealthFactor), loan.FormatHealthFactor(lr.Trigger)
		}
		k.logf("cycle block %d: loan %s health factor %s trigger %s: %s", head.Number, lr.Borrower.Hex(), hf, trig, d)
		delete(k.decisions, lr.Borrower)
	}
}

// busyWhy says what the keeper is waiting for now.
func (k *Keeper) busyWhy() string {
	if k.inflight != nil {
		return fmt.Sprintf("the protect of loan %s is in flight (nonce %d)", k.inflight.plan.borrower.Hex(), k.inflight.sent.Nonce)
	}
	return "a restart cancel is clearing a pending nonce"
}

// logBusy gives each watched loan its line while a transaction is in flight.
func (k *Keeper) logBusy(head Head, why string) {
	for _, b := range k.Watched() {
		k.logf("cycle block %d: loan %s waits: %s", head.Number, b.Hex(), why)
	}
}
