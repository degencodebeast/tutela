package weekend

import (
	"math/big"
	"strings"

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

// StockEstimate is one stock row. Estimate is nil, and Source is SourceNone, when neither source has a price.
// ChangePercent is the signed one-decimal change from Aave's price, empty when there is no estimate.
type StockEstimate struct {
	Symbol        string // the Aave token symbol, for example NVDAc
	Aave          *big.Rat
	Estimate      *big.Rat
	Source        Source
	ChangePercent string
}

// Estimates is the weekend line for one loan. HealthFactorAtEstimate (WAD) is nil unless every stock the loan
// holds has an estimate: the page never shows a number that mixes estimates with a frozen price.
type Estimates struct {
	Stocks                 []StockEstimate
	HealthFactorAtEstimate *big.Int
}

// Build prices each stock the loan holds: the perp mark first, then the Chainlink 24/7 feed, else none. USDC
// collateral stays fixed. Both maps are keyed by symbol without the token suffix ("NVDA").
func Build(in loan.Inputs, marks, feeds map[string]*big.Rat) Estimates {
	var out Estimates
	repriced := make([]health.Collateral, len(in.Collateral))
	complete := true
	for i, c := range in.Collateral {
		repriced[i] = c
		if !c.Stock {
			continue
		}
		key := trimToken(c.Symbol)
		row := StockEstimate{Symbol: c.Symbol, Aave: priceOf(c), Source: SourceNone}
		switch {
		case marks[key] != nil:
			row.Estimate, row.Source = marks[key], SourcePerp
		case feeds[key] != nil:
			row.Estimate, row.Source = feeds[key], SourceChainlink
		}
		if row.Estimate == nil {
			complete = false
		} else {
			row.ChangePercent = changePercent(row.Aave, row.Estimate)
			repriced[i].PriceE8 = floorE8(row.Estimate)
		}
		out.Stocks = append(out.Stocks, row)
	}
	if complete && len(out.Stocks) > 0 {
		if hf := health.HealthFactor(repriced, in.Debt); hf != nil {
			wad := new(big.Int).Mul(hf.Num(), big.NewInt(1e18))
			out.HealthFactorAtEstimate = wad.Div(wad, hf.Denom())
		}
	}
	return out
}

func priceOf(c health.Collateral) *big.Rat { return new(big.Rat).SetFrac(c.PriceE8, big.NewInt(1e8)) }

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
	if pct.Sign() < 0 {
		if !pct.IsInt() {
			tenths.Sub(tenths, big.NewInt(1)) // Quo truncates toward zero; step one further down
		}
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
