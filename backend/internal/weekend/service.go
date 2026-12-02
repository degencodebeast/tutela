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

// State is the market state the page shows.
type State string

const (
	StateOpen       State = "open"
	StateClosed     State = "closed"
	StateNoCalendar State = "no-calendar"
)

// View is the weekend line answer for one address. Stocks and HealthFactorAtEstimate are set only when the market
// is closed and the address has a loan.
type View struct {
	State                  State
	HasLoan                bool
	HealthFactorNow        *big.Int // Aave's own health factor, at its frozen prices (WAD)
	Stocks                 []StockEstimate
	HealthFactorAtEstimate *big.Int
}

// LoanReader reads one loan's collateral and debt.
type LoanReader interface {
	ReadInputs(ctx context.Context, borrower common.Address) (loan.Inputs, error)
}

// PerpPrices gives the perp mark price per stock symbol.
type PerpPrices interface {
	Marks(ctx context.Context) (map[string]*big.Rat, error)
}

// Service answers the weekend line. Now is the clock; production passes ClockFrom.
type Service struct {
	Loans LoanReader
	Perp  PerpPrices
	Chain Caller
	Now   func() time.Time
}

// ClockFrom is the clock. A fork-mode server may be told a fixed time (the verify skill and the tests need a closed
// market on any day); a mainnet server always uses the real time.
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
	open, err := MarketOpen(s.Now())
	if err != nil {
		return View{State: StateNoCalendar}, nil
	}
	if open {
		return View{State: StateOpen}, nil
	}
	in, err := s.Loans.ReadInputs(ctx, borrower)
	if err != nil {
		return View{}, err
	}
	view := View{State: StateClosed, HasLoan: in.HasLoan}
	if !in.HasLoan {
		return view, nil
	}
	view.HealthFactorNow = in.HealthFactor
	marks, err := s.Perp.Marks(ctx)
	if err != nil {
		log.Printf("weekend: perp prices failed: %v", err)
		marks = nil
	}
	var feeds map[string]*big.Rat
	if needsFeed(in, marks) {
		feeds = FeedPrices(ctx, s.Chain)
	}
	est := Build(in, marks, feeds)
	view.Stocks, view.HealthFactorAtEstimate = est.Stocks, est.HealthFactorAtEstimate
	return view, nil
}

// needsFeed: a held stock has no perp price and has a Chainlink feed.
func needsFeed(in loan.Inputs, marks map[string]*big.Rat) bool {
	for _, c := range in.Collateral {
		if !c.Stock {
			continue
		}
		key := trimToken(c.Symbol)
		if _, has := Feeds[key]; has && marks[key] == nil {
			return true
		}
	}
	return false
}
