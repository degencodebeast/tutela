package weekend

import (
	"context"
	"fmt"
	"log"
	"math/big"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// State is the feed state the page shows.
type State string

const (
	StateLive       State = "live"
	StatePaused     State = "paused"
	StateNoCalendar State = "no-calendar"
)

// WarningLead is how long before a feed pause starts the warning window opens.
const WarningLead = 24 * time.Hour

// View is the weekend line answer for one address. Stocks and HealthFactorAtEstimate are set only while the feeds are
// paused and the address has a loan. Inside the warning window (from WarningLead before a pause starts until it ends)
// PauseStart and PauseEnd are that pause's times from the feed pause calendar, Now is the server clock, and before the
// pause starts HealthFactorStressed and Stress are set when a stress move is known.
type View struct {
	State                  State
	WarningWindow          bool
	PauseStart, PauseEnd   *time.Time
	Now                    time.Time
	HealthFactorStressed   *big.Int
	Stress                 *Move
	HasLoan                bool
	HealthFactorNow        *big.Int // Aave's own health factor, at its paused prices (WAD)
	Stocks                 []StockEstimate
	HealthFactorAtEstimate *big.Int
	// While the feeds are paused and the loan holds stocks: GuardFeedAge is how old the oldest of the loan's stock
	// feeds is (the feed Aave's oracle uses for each reserve, as the contract reads it), GuardCanAct says whether that
	// age is within MaxFeedAge (the contract accepts exactly that age), and GuardStopsAt is that feed's update time plus
	// MaxFeedAge. All nil when not paused, with no stock held, or when a feed read failed.
	GuardFeedAge *time.Duration
	GuardCanAct  *bool
	GuardStopsAt *time.Time
}

// LoanReader reads one loan's collateral and debt.
type LoanReader interface {
	ReadInputs(ctx context.Context, borrower common.Address) (loan.Inputs, error)
}

// GuardFeeds gives the update time of the feed Aave's oracle uses for each stock symbol (for example NVDAc).
type GuardFeeds interface {
	StockFeedUpdates(ctx context.Context, symbols []string) (map[string]time.Time, error)
}

// PerpPrices gives the perp mark price per stock symbol.
type PerpPrices interface {
	Marks(ctx context.Context) (map[string]Quote, error)
}

// Service answers the weekend line. Now is the clock; production passes ClockFrom.
type Service struct {
	Loans LoanReader
	Perp  PerpPrices
	Chain Caller
	// Feeds reads the feeds the guard checks; nil means the guard fields stay empty.
	Feeds GuardFeeds
	Now   func() time.Time
	// StressMove is the reopen stress source; nil means none (no warning before the pause).
	StressMove MoveSource
}

// ClockFrom is the clock. A fork-mode server may be told a fixed time (the verify skill and the tests need a pause
// on any day); a mainnet server always uses the real time.
func ClockFrom(fork bool, override string) (func() time.Time, error) {
	if !fork || override == "" {
		return time.Now, nil
	}
	fixed, err := time.Parse(time.RFC3339, override)
	if err != nil {
		return nil, fmt.Errorf("fixed time must be RFC 3339: %w", err)
	}
	return func() time.Time { return fixed }, nil
}

func (s Service) Read(ctx context.Context, borrower common.Address) (View, error) {
	now := s.Now()
	// The window is the calendar's pause that overlaps [now, now + lead]; the extra nanosecond makes the opening
	// moment (exactly lead before the start) part of the window.
	windows, err := PauseWindows(now, now.Add(WarningLead+time.Nanosecond))
	if err != nil {
		return View{State: StateNoCalendar}, nil
	}
	if len(windows) == 0 {
		return View{State: StateLive}, nil
	}
	start, end := windows[0][0], windows[0][1]
	state := StateLive
	if !start.After(now) {
		state = StatePaused
	}
	in, err := s.Loans.ReadInputs(ctx, borrower)
	if err != nil {
		return View{}, err
	}
	view := View{State: state, WarningWindow: true, PauseStart: &start, PauseEnd: &end, Now: now, HasLoan: in.HasLoan}
	if !in.HasLoan {
		return view, nil
	}
	view.HealthFactorNow = in.HealthFactor
	if state == StateLive {
		if s.StressMove != nil {
			if move, ok := s.StressMove(); ok {
				view.HealthFactorStressed, view.Stress = Stress(in, move.Percent), &move
			}
		}
		return view, nil
	}
	// Paused: the guard's feed ages and the estimate prices do not depend on each other, so they are read at the same
	// time. readGuardReach sets only the guard fields; this goroutine sets the others.
	guardDone := make(chan struct{})
	go func() {
		defer close(guardDone)
		s.readGuardReach(ctx, in, now, &view)
	}()
	marks, err := s.Perp.Marks(ctx)
	if err != nil {
		log.Printf("weekend: perp prices failed: %v", err)
		marks = nil
	}
	var feeds map[string]Quote
	if needsFeed(in, marks) {
		feeds = FeedPrices(ctx, s.Chain, now)
	}
	est := Build(in, marks, feeds)
	<-guardDone // the guard fields are in view only after this
	view.Stocks, view.HealthFactorAtEstimate = est.Stocks, est.HealthFactorAtEstimate
	return view, nil
}

// needsFeed: a stock has no perp price and has a Chainlink feed.
func needsFeed(in loan.Inputs, marks map[string]Quote) bool {
	for _, p := range in.StockPrices {
		key := trimToken(p.Symbol)
		if _, has := Feeds[key]; has && marks[key].Price == nil {
			return true
		}
	}
	return false
}

// readGuardReach sets the guard fields from the oldest update among the feeds of the stocks the loan holds. A failed
// read, no stock held or no Feeds source leaves them nil: the age is then unknown and nothing is claimed.
func (s Service) readGuardReach(ctx context.Context, in loan.Inputs, now time.Time, view *View) {
	if s.Feeds == nil {
		return
	}
	var symbols []string
	for _, c := range in.Collateral {
		if c.Stock && c.Amount != nil && c.Amount.Sign() > 0 {
			symbols = append(symbols, c.Symbol)
		}
	}
	if len(symbols) == 0 {
		return
	}
	updates, err := s.Feeds.StockFeedUpdates(ctx, symbols)
	if err != nil {
		log.Printf("weekend: guard feed read failed: %v", err)
		return
	}
	var oldest time.Time
	for _, sym := range symbols {
		u, ok := updates[sym]
		if !ok {
			return
		}
		if oldest.IsZero() || u.Before(oldest) {
			oldest = u
		}
	}
	age := now.Sub(oldest)
	canAct, stops := age <= MaxFeedAge, oldest.Add(MaxFeedAge)
	view.GuardFeedAge, view.GuardCanAct, view.GuardStopsAt = &age, &canAct, &stops
}
