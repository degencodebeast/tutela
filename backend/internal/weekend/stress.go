package weekend

import (
	"math/big"

	"tutela/backend/internal/gap"
	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

// Move is the reopen stress: the largest reopen move of any of the 8 stocks, in percent, with the period it was
// measured over (shown to the borrower as given).
type Move struct {
	Percent *big.Rat
	Window  string
}

// MoveSource gives the stress move, or false when there is none. The real source is StressFromResult; no source
// means no stressed health factor and no warning before the pause.
type MoveSource func() (Move, bool)

// Stress is the loan's health factor (WAD) with every stock collateral reserve priced lower by percent, each reserve
// on its own (USDC collateral stays fixed), as the spoke would compute it at those prices. Nil when the loan has no debt.
func Stress(in loan.Inputs, percent *big.Rat) *big.Int {
	keep := new(big.Rat).Sub(big.NewRat(1, 1), new(big.Rat).Quo(percent, big.NewRat(100, 1)))
	stressed := make([]health.Collateral, len(in.Collateral))
	for i, c := range in.Collateral {
		stressed[i] = c
		if c.Stock {
			stressed[i].PriceE8 = floorE8(new(big.Rat).Mul(priceE8(c.PriceE8), keep))
		}
	}
	hf := health.HealthFactor(stressed, in.Debt)
	if hf == nil {
		return nil
	}
	wad := new(big.Int).Mul(hf.Num(), big.NewInt(1e18))
	return wad.Div(wad, hf.Denom())
}

// StressFromResult is the source of the warning: the largest reopen fall of any of the 8 stocks in the committed gap
// result (a rise does not hurt a loan), as a positive percent, with the result's window text. No fall, or a number
// that is not a percent between 0 and 100, gives no move.
func StressFromResult(r gap.Result) MoveSource {
	pct, ok := new(big.Rat).SetString(r.LargestFall.Percent)
	if !ok || pct.Sign() >= 0 || pct.Cmp(big.NewRat(-100, 1)) <= 0 {
		return func() (Move, bool) { return Move{}, false }
	}
	move := Move{Percent: pct.Neg(pct), Window: r.Window.Text}
	return func() (Move, bool) { return move, true }
}
