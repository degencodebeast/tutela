package weekend

import (
	"math/big"
	"testing"
	"time"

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

var allStocks = []string{"AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"}

// inputs builds a loan with debt $1,000. Aave's price of each stock the loan holds is its own; the other stocks get
// distinct prices of their own (101, 102, ...), so a swap between rows fails.
func inputs(c ...health.Collateral) loan.Inputs {
	held := map[string]*big.Int{}
	for _, h := range c {
		if h.Stock {
			held[h.Symbol] = h.PriceE8
		}
	}
	var prices []loan.StockPrice
	for i, sym := range allStocks {
		p := held[sym]
		if p == nil {
			p = big.NewInt(int64(101+i) * 1e8)
		}
		prices = append(prices, loan.StockPrice{Symbol: sym, PriceE8: p})
	}
	return loan.Inputs{HasLoan: true, HealthFactor: big.NewInt(2e18), Collateral: c, StockPrices: prices,
		Debt: health.Debt{Units: big.NewInt(1000e6), Decimals: 6, PriceE8: big.NewInt(1e8)}}
}

func q(price string, age time.Duration) Quote { return Quote{Price: rat(price), Age: age} }

func byName(rows []StockEstimate) map[string]StockEstimate {
	m := map[string]StockEstimate{}
	for _, s := range rows {
		m[s.Symbol] = s
	}
	return m
}

// Aave: NVDAc 10 x $180 at 70% = 1260, AAPLc 5 x $250 at 60% = 750, debt $1,000. At the estimates $173.70 and
// $247.50: 1215.9 + 742.5 = 1958.4, so the health factor is 1.9584, shown as 1.95.
func TestBuild_healthAtPerpEstimates(t *testing.T) {
	marks := map[string]Quote{"NVDA": q("173.70", 7*time.Second), "AAPL": q("247.50", 9*time.Second)}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000)), marks, nil)
	if got.HealthFactorAtEstimate == nil || loan.FormatHealthFactor(got.HealthFactorAtEstimate) != "1.95" {
		t.Fatalf("health at estimate = %v, want 1.95", got.HealthFactorAtEstimate)
	}
	s := byName(got.Stocks)
	n := s["NVDAc"]
	if n.Source != SourcePerp || n.Estimate.FloatString(2) != "173.70" || n.Aave.FloatString(2) != "180.00" || n.ChangePercent != "-3.5" || n.Age != 7*time.Second || !n.Held {
		t.Errorf("NVDAc row = %+v", n)
	}
	if a := s["AAPLc"]; a.ChangePercent != "-1.0" || a.Age != 9*time.Second {
		t.Errorf("AAPLc row = %+v", a)
	}
}

func TestBuild_listsAllEightStocksAndMarksTheHeldOnes(t *testing.T) {
	got := Build(inputs(stock("NVDAc", 10, 180, 7000)), map[string]Quote{"NVDA": q("173.70", 0)}, nil)
	if len(got.Stocks) != 8 {
		t.Fatalf("%d rows, want 8", len(got.Stocks))
	}
	for i, sym := range allStocks {
		if got.Stocks[i].Symbol != sym {
			t.Errorf("row %d = %s, want %s", i, got.Stocks[i].Symbol, sym)
		}
	}
	s := byName(got.Stocks)
	if !s["NVDAc"].Held || s["TSLAc"].Held {
		t.Errorf("held flags wrong: NVDAc %v, TSLAc %v", s["NVDAc"].Held, s["TSLAc"].Held)
	}
	if s["TSLAc"].Aave.FloatString(0) != "107" || s["AAPLc"].Aave.FloatString(0) != "101" {
		t.Errorf("Aave prices of unheld stocks: TSLAc %v AAPLc %v", s["TSLAc"].Aave, s["AAPLc"].Aave)
	}
}

func TestBuild_usdcCollateralStaysFixed(t *testing.T) {
	// USDC 500 at 80% adds 400 to both sides: (1958.4 + 400) / 1000 = 2.3584.
	marks := map[string]Quote{"NVDA": q("173.70", 0), "AAPL": q("247.50", 0)}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000), usdc(500, 8000)), marks, nil)
	if loan.FormatHealthFactor(got.HealthFactorAtEstimate) != "2.35" {
		t.Fatalf("health at estimate = %v, want 2.35", got.HealthFactorAtEstimate)
	}
}

func TestBuild_perpFirstThenChainlinkThenNone(t *testing.T) {
	marks := map[string]Quote{"NVDA": q("170", time.Second), "TSLA": q("400", 2*time.Second)}
	feeds := map[string]Quote{"NVDA": q("999", 3*time.Minute), "GOOGL": q("290", 5*time.Minute)}
	got := Build(inputs(stock("NVDAc", 1, 180, 7000), stock("GOOGLc", 1, 300, 7000), stock("AAPLc", 1, 250, 6000), stock("TSLAc", 1, 410, 7000)), marks, feeds)
	s := byName(got.Stocks)
	if n := s["NVDAc"]; n.Source != SourcePerp || n.Estimate.FloatString(0) != "170" || n.Age != time.Second {
		t.Errorf("perp must win over the feed: %+v", n)
	}
	if g := s["GOOGLc"]; g.Source != SourceChainlink || g.Estimate.FloatString(0) != "290" || g.Age != 5*time.Minute {
		t.Errorf("GOOGLc = %+v", g)
	}
	if a := s["AAPLc"]; a.Source != SourceNone || a.Estimate != nil || a.ChangePercent != "" || a.Age != 0 {
		t.Errorf("AAPLc = %+v", a)
	}
	if s["TSLAc"].Source != SourcePerp {
		t.Errorf("TSLAc = %+v", s["TSLAc"])
	}
}

// Q59-1: a held stock with no estimate stays at Aave's price while the others move. NVDAc 10 x 180 at 70% moves to 173.70
// (1215.9); AAPLc 5 x 250 at 60% stays (750): 1965.9 / 1000 = 1.9659, shown as 1.96.
func TestBuild_heldStockWithoutEstimateStaysAtAavePrice(t *testing.T) {
	marks := map[string]Quote{"NVDA": q("173.70", 0)}
	got := Build(inputs(stock("NVDAc", 10, 180, 7000), stock("AAPLc", 5, 250, 6000)), marks, nil)
	if got.HealthFactorAtEstimate == nil || loan.FormatHealthFactor(got.HealthFactorAtEstimate) != "1.96" {
		t.Fatalf("health at estimate = %v, want 1.96", got.HealthFactorAtEstimate)
	}
	if a := byName(got.Stocks)["AAPLc"]; a.Source != SourceNone || !a.Held {
		t.Errorf("AAPLc = %+v", a)
	}
}

func TestBuild_noHealthNumberWhenNoHeldStockHasAnEstimate(t *testing.T) {
	// The perp has TSLA, which the loan does not hold: the health factor would equal Aave's, so none is shown.
	got := Build(inputs(stock("NVDAc", 10, 180, 7000)), map[string]Quote{"TSLA": q("400", 0)}, nil)
	if got.HealthFactorAtEstimate != nil {
		t.Fatalf("health at estimate = %v, want none", got.HealthFactorAtEstimate)
	}
	if s := byName(got.Stocks)["TSLAc"]; s.Source != SourcePerp || s.Held {
		t.Errorf("TSLAc = %+v", s)
	}
}

func TestBuild_risesAndFallsRoundTheCautiousWay(t *testing.T) {
	marks := map[string]Quote{"NVDA": q("173.69", 0), "AAPL": q("258.73", 0)}
	got := Build(inputs(stock("NVDAc", 1, 180, 7000), stock("AAPLc", 1, 250, 6000)), marks, nil)
	s := byName(got.Stocks)
	if s["NVDAc"].ChangePercent != "-3.6" {
		t.Errorf("fall = %q, want -3.6", s["NVDAc"].ChangePercent)
	}
	if s["AAPLc"].ChangePercent != "3.4" {
		t.Errorf("rise = %q, want 3.4", s["AAPLc"].ChangePercent)
	}
}
