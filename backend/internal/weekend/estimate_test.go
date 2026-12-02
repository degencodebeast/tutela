package weekend

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

func rat(s string) *big.Rat { r, _ := new(big.Rat).SetString(s); return r }

func stock(sym string, whole, priceUSD int64, bps uint16) health.Collateral {
	return health.Collateral{Symbol: sym, Stock: true, Amount: big.NewInt(whole * 1e8), Decimals: 8, PriceE8: big.NewInt(priceUSD * 1e8), FactorBps: bps}
}

func usdc(whole int64, bps uint16) health.Collateral {
	return health.Collateral{Symbol: "USDC", Amount: big.NewInt(whole * 1e6), Decimals: 6, PriceE8: big.NewInt(1e8), FactorBps: bps}
}

func inputs(c ...health.Collateral) loan.Inputs {
	return loan.Inputs{HasLoan: true, HealthFactor: big.NewInt(2e18), Collateral: c,
		Debt: health.Debt{Units: big.NewInt(1000e6), Decimals: 6, PriceE8: big.NewInt(1e8)}}
}

func byName(v Estimates) map[string]StockEstimate {
	m := map[string]StockEstimate{}
	for _, s := range v.Stocks {
		m[s.Symbol] = s
	}
	return m
}

// Aave: NVDAc 10 x $180 at 70% = 1260, AAPLc 5 x $250 at 60% = 750, debt $1,000. At the estimates $173.70 and
// $247.50: 1215.9 + 742.5 = 1958.4, so the health factor is 1.9584, shown as 1.95.
func TestBuild_healthAtPerpEstimates(t *testing.T) {
	marks := map[string]*big.Rat{"NVDA": rat("173.70"), "AAPL": rat("247.50")}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000)), marks, nil)
	if got.HealthFactorAtEstimate == nil || loan.FormatHealthFactor(got.HealthFactorAtEstimate) != "1.95" {
		t.Fatalf("health at estimate = %v, want 1.95", got.HealthFactorAtEstimate)
	}
	s := byName(got)
	if s["NVDAc"].Source != SourcePerp || s["NVDAc"].Estimate.FloatString(2) != "173.70" || s["NVDAc"].Aave.FloatString(2) != "180.00" || s["NVDAc"].ChangePercent != "-3.5" {
		t.Errorf("NVDAc row = %+v", s["NVDAc"])
	}
	if s["AAPLc"].ChangePercent != "-1.0" {
		t.Errorf("AAPLc change = %q", s["AAPLc"].ChangePercent)
	}
}

func TestBuild_usdcCollateralStaysFixed(t *testing.T) {
	// USDC 500 at 80% adds 400 to both sides: (1958.4 + 400) / 1000 = 2.3584.
	marks := map[string]*big.Rat{"NVDA": rat("173.70"), "AAPL": rat("247.50")}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000), usdc(500, 8000)), marks, nil)
	if loan.FormatHealthFactor(got.HealthFactorAtEstimate) != "2.35" {
		t.Fatalf("health at estimate = %v, want 2.35", got.HealthFactorAtEstimate)
	}
	if len(got.Stocks) != 2 {
		t.Fatalf("USDC must not be a stock row: %d rows", len(got.Stocks))
	}
}

func TestBuild_perpFirstThenChainlinkThenNone(t *testing.T) {
	marks := map[string]*big.Rat{"NVDA": rat("170"), "TSLA": rat("400")} // GOOGL and AAPL not listed
	feeds := map[string]*big.Rat{"NVDA": rat("999"), "GOOGL": rat("290")}
	got := Build(inputs(stock("NVDAc", 1, 180, 7000), stock("GOOGLc", 1, 300, 7000), stock("AAPLc", 1, 250, 6000), stock("TSLAc", 1, 410, 7000)), marks, feeds)
	s := byName(got)
	if s["NVDAc"].Source != SourcePerp || s["NVDAc"].Estimate.FloatString(0) != "170" {
		t.Errorf("perp must win over the feed: %+v", s["NVDAc"])
	}
	if s["GOOGLc"].Source != SourceChainlink || s["GOOGLc"].Estimate.FloatString(0) != "290" {
		t.Errorf("GOOGLc = %+v", s["GOOGLc"])
	}
	if s["AAPLc"].Source != SourceNone || s["AAPLc"].Estimate != nil || s["AAPLc"].ChangePercent != "" {
		t.Errorf("AAPLc = %+v", s["AAPLc"])
	}
	if s["TSLAc"].Source != SourcePerp {
		t.Errorf("TSLAc = %+v", s["TSLAc"])
	}
}

func TestBuild_noHealthNumberWhenAnyStockHasNoEstimate(t *testing.T) {
	marks := map[string]*big.Rat{"NVDA": rat("173.70")}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000)), marks, nil)
	if got.HealthFactorAtEstimate != nil {
		t.Fatalf("health at estimate = %v, want none (design: no number with a missing estimate)", got.HealthFactorAtEstimate)
	}
}

func TestBuild_risesAndFallsRoundTheCautiousWay(t *testing.T) {
	// 180 -> 173.69 is -3.5056%: a fall rounds away from zero, -3.6. 180 -> 186.29 is +3.4944%: a rise rounds down, 3.4.
	marks := map[string]*big.Rat{"NVDA": rat("173.69"), "AAPL": rat("258.73")}
	got := Build(inputs(stock("NVDAc", 1, 180, 7000), stock("AAPLc", 1, 250, 6000)), marks, nil)
	s := byName(got)
	if s["NVDAc"].ChangePercent != "-3.6" {
		t.Errorf("fall = %q, want -3.6", s["NVDAc"].ChangePercent)
	}
	if s["AAPLc"].ChangePercent != "3.4" { // 258.73/250 = +3.492%
		t.Errorf("rise = %q, want 3.4", s["AAPLc"].ChangePercent)
	}
}
