package weekend

import (
	"math/big"
	"os"

	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

// Move is the reopen stress: the largest reopen move of any of the 8 stocks, in percent, with the period it was
// measured over (shown to the borrower as given).
type Move struct {
	Percent *big.Rat
	Window  string
}

// MoveSource gives the stress move, or false when there is none. The real source is the committed result of the reopen
// study; until it lands, no source means no stressed health factor and no warning before the pause.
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

// TestMoveFromEnv is a fork-only stand-in for the real source, so a page run can show the warning: "12.5:test window"
// gives 12.5 percent over a window named "test window". Mainnet ignores it, and so does a missing or bad value.
func TestMoveFromEnv(fork bool) MoveSource {
	raw := os.Getenv("TUTELA_STRESS_MOVE")
	if !fork || raw == "" {
		return nil
	}
	pct, window := raw, ""
	for i := range raw {
		if raw[i] == ':' {
			pct, window = raw[:i], raw[i+1:]
			break
		}
	}
	r, ok := new(big.Rat).SetString(pct)
	if !ok || r.Sign() <= 0 || r.Cmp(big.NewRat(100, 1)) >= 0 {
		return nil
	}
	return func() (Move, bool) { return Move{Percent: r, Window: window}, true }
}
