package weekend

import (
	"math/big"
	"strings"
	"time"

	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

// Source says where a stock's estimate came from.
type Source string

const (
	SourcePerp      Source = "perp"
	SourceChainlink Source = "chainlink"
	SourceNone      Source = "none"
)

// Quote is a price with its age: the time since the perp mark was fetched, or since the Chainlink answer was updated.
type Quote struct {
	Price *big.Rat
	Age   time.Duration
}

// StockEstimate is one stock row. Estimate is nil, and Source is SourceNone, when neither source has a price.
// ChangePercent is the signed one-decimal change from Aave's price, empty when there is no estimate. Held says the
// loan holds this stock. Age is the age of the estimate, zero when there is none.
type StockEstimate struct {
	Symbol        string // the Aave token symbol, for example NVDAc
	Aave          *big.Rat
	Estimate      *big.Rat
	Source        Source
	ChangePercent string
	Held          bool
	Age           time.Duration
}

// Estimates is the weekend line for one loan: a row for each of the 8 stocks, and the health factor (WAD) with every
// stock the loan holds moved to its estimate together. A held stock with no estimate stays at Aave's price, and USDC
// collateral stays fixed. HealthFactorAtEstimate is nil when no held stock has an estimate (it would equal Aave's).
type Estimates struct {
	Stocks                 []StockEstimate
	HealthFactorAtEstimate *big.Int
}

// Build prices all 8 stocks: the perp mark first, then the Chainlink 24/7 feed, else none. Both maps are keyed by
// symbol without the token suffix ("NVDA").
func Build(in loan.Inputs, marks, feeds map[string]Quote) Estimates {
	held := map[string]bool{}
	for _, c := range in.Collateral {
		if c.Stock {
			held[c.Symbol] = true
		}
	}
	var out Estimates
	estimates := map[string]*big.Rat{} // by Aave token symbol
	for _, p := range in.StockPrices {
		key := trimToken(p.Symbol)
		row := StockEstimate{Symbol: p.Symbol, Aave: priceE8(p.PriceE8), Source: SourceNone, Held: held[p.Symbol]}
		switch {
		case marks[key].Price != nil:
			row.Estimate, row.Source, row.Age = marks[key].Price, SourcePerp, marks[key].Age
		case feeds[key].Price != nil:
			row.Estimate, row.Source, row.Age = feeds[key].Price, SourceChainlink, feeds[key].Age
		}
		if row.Estimate != nil {
			row.ChangePercent = changePercent(row.Aave, row.Estimate)
			estimates[p.Symbol] = row.Estimate
		}
		out.Stocks = append(out.Stocks, row)
	}
	heldEstimated := false
	repriced := make([]health.Collateral, len(in.Collateral))
	for i, c := range in.Collateral {
		repriced[i] = c
		if est := estimates[c.Symbol]; c.Stock && est != nil {
			repriced[i].PriceE8 = floorE8(est)
			heldEstimated = true
		}
	}
	if heldEstimated {
		if hf := health.HealthFactor(repriced, in.Debt); hf != nil {
			wad := new(big.Int).Mul(hf.Num(), big.NewInt(1e18))
			out.HealthFactorAtEstimate = wad.Div(wad, hf.Denom())
		}
	}
	return out
}

func priceE8(e8 *big.Int) *big.Rat { return new(big.Rat).SetFrac(e8, big.NewInt(1e8)) }

func floorE8(r *big.Rat) *big.Int {
	n := new(big.Int).Mul(r.Num(), big.NewInt(1e8))
	return n.Div(n, r.Denom())
}

// changePercent is (estimate - aave) / aave in percent with one decimal. A fall rounds away from zero and a rise
// rounds toward zero, so the line never shows a smaller fall or a bigger rise than the estimate has.
func changePercent(aave, estimate *big.Rat) string {
	if aave.Sign() == 0 {
		return ""
	}
	pct := new(big.Rat).Quo(new(big.Rat).Sub(estimate, aave), aave)
	pct.Mul(pct, big.NewRat(1000, 1)) // tenths of a percent
	tenths := new(big.Int).Quo(pct.Num(), pct.Denom())
	if pct.Sign() < 0 && !pct.IsInt() {
		tenths.Sub(tenths, big.NewInt(1)) // Quo truncates toward zero; step one further down
	}
	sign, abs := "", new(big.Int).Abs(tenths)
	if tenths.Sign() < 0 {
		sign = "-"
	}
	whole, frac := new(big.Int).DivMod(abs, big.NewInt(10), new(big.Int))
	return sign + whole.String() + "." + frac.String()
}

// trimToken turns an Aave token symbol ("NVDAc") into the stock symbol ("NVDA").
func trimToken(symbol string) string { return strings.TrimSuffix(symbol, "c") }
