package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

// Worked examples are computed by hand from the spec (4.7), not by the code under test.
// Prices have 8 decimals (1e8 = $1). Stocks have 8 decimals, USDC 6.

func stock(sym string, units, priceUSD, factorBps int64) health.Collateral {
	return health.Collateral{Symbol: sym, Stock: true, Amount: big.NewInt(units), Decimals: 8, PriceE8: big.NewInt(priceUSD * 1e8), FactorBps: uint16(factorBps)}
}

func usdc(units int64, factorBps int64) health.Collateral {
	return health.Collateral{Symbol: "USDC", Amount: big.NewInt(units), Decimals: 6, PriceE8: big.NewInt(1e8), FactorBps: uint16(factorBps)}
}

func debt(usdcUnits int64) health.Debt {
	return health.Debt{Units: big.NewInt(usdcUnits), Decimals: 6, PriceE8: big.NewInt(1e8)}
}

func rat(t *testing.T, s string) *big.Rat {
	t.Helper()
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		t.Fatalf("bad rational %q", s)
	}
	return r
}

func eq(t *testing.T, name string, got *big.Rat, want string) {
	t.Helper()
	if got == nil {
		t.Fatalf("%s is nil, want %s", name, want)
	}
	if got.Cmp(rat(t, want)) != 0 {
		t.Errorf("%s = %s, want %s", name, got.RatString(), want)
	}
}

// One stock, factor 70%, 10 tokens at $180 = $1,800; collateral value x factor = $1,260. Debt $1,050 gives HF 1.2.
func TestCompute_stockOnlyLoan_marginIsOneMinusOneOverHF(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000)}, debt(1_050_000_000))
	eq(t, "margin", r.Margin, "1/6") // 1 - 1/1.2
	eq(t, "collateral", r.CollateralUSD, "1800")
	eq(t, "debt", r.DebtUSD, "1050")
	line := r.Stocks[0]
	eq(t, "liquidation price", line.LiquidationPrice, "150") // 1050 / (0.7 x 10)
	eq(t, "drop", line.Drop, "1/6")
}

// Two stocks. NVDAc: 10 at $180, factor 70% -> 1,260. AAPLc: 4 at $250, factor 78% -> 780. Debt $1,750; HF = 2040/1750.
// NVDAc liquidates when 0.7 x 10 x p + 780 = 1750 -> p = 970/7. Margin = 1 - 1750/2040.
func TestCompute_twoStocks_liquidationPricePerStockHoldsTheOtherFixed(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000), stock("AAPLc", 4e8, 250, 7800)}, debt(1_750_000_000))
	eq(t, "NVDAc liquidation", r.Stocks[0].LiquidationPrice, "970/7")
	// AAPLc: 0.78 x 4 x p + 1260 = 1750 -> p = 490/3.12
	eq(t, "AAPLc liquidation", r.Stocks[1].LiquidationPrice, "6125/39")
	eq(t, "margin", r.Margin, "29/204") // 1 - 1750/2040
}

// R17: when one stock at zero still leaves HF above 1, that stock has no single-stock liquidation price.
func TestCompute_otherStockAloneCoversDebt_noSingleStockLiquidationPrice(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000), stock("AAPLc", 4e8, 250, 7800)}, debt(700_000_000))
	for _, line := range r.Stocks { // NVDAc: AAPLc alone gives 780 > 700. AAPLc: NVDAc alone gives 1260 > 700.
		if line.LiquidationPrice != nil || line.Drop != nil {
			t.Errorf("%s: want no liquidation price, got %v", line.Symbol, line.LiquidationPrice)
		}
	}
}

// With the other collateral exactly equal to the debt, HF at zero is exactly 1, not above: a price of 0 applies.
func TestCompute_otherStockExactlyCoversDebt_liquidationPriceIsZero(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000), stock("AAPLc", 4e8, 250, 7800)}, debt(780_000_000))
	eq(t, "NVDAc liquidation", r.Stocks[0].LiquidationPrice, "0")
	eq(t, "NVDAc drop", r.Stocks[0].Drop, "1")
}

// USDC collateral is held fixed in the margin line: stock value x factor 1,260, USDC 100 x 100% = 100, debt 1,050.
// Stocks fall by x: 1260 (1 - x) + 100 = 1050 -> x = 1 - 950/1260 = 31/126.
func TestCompute_usdcCollateralHeldFixedInMarginLine(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000), usdc(100_000_000, 10000)}, debt(1_050_000_000))
	eq(t, "margin", r.Margin, "31/126")
	if len(r.Stocks) != 1 {
		t.Fatalf("stock lines %d, want 1 (USDC is not a stock line)", len(r.Stocks))
	}
	eq(t, "collateral", r.CollateralUSD, "1900")
	eq(t, "liquidation", r.Stocks[0].LiquidationPrice, "950/7") // (1050 - 100) / (0.7 x 10)
}

// X = 0 at HF <= 1.
func TestCompute_healthFactorAtOrBelowOne_marginIsZero(t *testing.T) {
	for _, d := range []int64{1_260_000_000, 1_500_000_000} { // HF 1.0 and 0.84
		r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000)}, debt(d))
		eq(t, "margin", r.Margin, "0")
	}
}

func TestCompute_usdcAloneCoversDebt_marginIsWholeFall(t *testing.T) {
	r := health.Compute([]health.Collateral{stock("NVDAc", 10e8, 180, 7000), usdc(2_000_000_000, 10000)}, debt(1_000_000_000))
	eq(t, "margin", r.Margin, "1")
}

// 10 NVDAc at $180 with factor 70% = $1,260 weighted; debt $1,000: health factor 1.26.
func TestHealthFactor_weightedCollateralOverDebt(t *testing.T) {
	got := health.HealthFactor([]health.Collateral{stock("NVDAc", 10e8, 180, 7000)}, debt(1_000_000_000))
	if want := rat(t, "63/50"); got.Cmp(want) != 0 {
		t.Fatalf("got %s, want %s", got.RatString(), want.RatString())
	}
}

func TestHealthFactor_noDebtHasNoHealthFactor(t *testing.T) {
	if got := health.HealthFactor([]health.Collateral{stock("NVDAc", 10e8, 180, 7000)}, debt(0)); got != nil {
		t.Fatalf("got %s, want nil", got.RatString())
	}
}

func TestWithdraw_removesStockFromTheNamedSymbol(t *testing.T) {
	coll := []health.Collateral{stock("NVDAc", 10e8, 180, 7000), stock("AAPLc", 4e8, 250, 7800)}
	after := health.Withdraw(coll, "NVDAc", big.NewInt(5e8))
	if after[0].Amount.Cmp(big.NewInt(5e8)) != 0 || after[1].Amount.Cmp(big.NewInt(4e8)) != 0 {
		t.Fatalf("amounts %s %s", after[0].Amount, after[1].Amount)
	}
	if coll[0].Amount.Cmp(big.NewInt(10e8)) != 0 {
		t.Fatal("the input slice changed")
	}
}

func TestWithdraw_moreThanSuppliedLeavesZero(t *testing.T) {
	after := health.Withdraw([]health.Collateral{stock("NVDAc", 1e8, 180, 7000)}, "NVDAc", big.NewInt(9e8))
	if after[0].Amount.Sign() != 0 {
		t.Fatalf("amount %s", after[0].Amount)
	}
}

func TestRepay_lowersTheDebtAndStopsAtZero(t *testing.T) {
	d := health.Repay(debt(1_000_000_000), big.NewInt(400_000_000))
	if d.Units.Cmp(big.NewInt(600_000_000)) != 0 {
		t.Fatalf("units %s", d.Units)
	}
	if got := health.Repay(debt(10), big.NewInt(99)); got.Units.Sign() != 0 {
		t.Fatalf("units %s", got.Units)
	}
}

// Borrow adds to the debt. Distinct amounts: a swap between debt and amount fails.
func TestBorrow_addsToTheDebt(t *testing.T) {
	d := health.Borrow(debt(300_000_000), big.NewInt(25_000_000))
	if d.Units.Cmp(big.NewInt(325_000_000)) != 0 {
		t.Errorf("debt = %s, want 325000000", d.Units)
	}
}

func TestBorrow_doesNotChangeTheInput(t *testing.T) {
	in := debt(300_000_000)
	health.Borrow(in, big.NewInt(1))
	if in.Units.Cmp(big.NewInt(300_000_000)) != 0 {
		t.Errorf("input changed to %s", in.Units)
	}
}

// Supply adds to a reserve the loan already holds.
func TestSupply_addsToAnExistingStock(t *testing.T) {
	coll := []health.Collateral{stock("NVDAc", 2e8, 180, 7000)}
	after := health.Supply(coll, stock("NVDAc", 3e8, 180, 7000))
	if len(after) != 1 || after[0].Amount.Cmp(big.NewInt(5e8)) != 0 {
		t.Fatalf("after = %+v", after)
	}
	if coll[0].Amount.Cmp(big.NewInt(2e8)) != 0 {
		t.Errorf("input changed to %s", coll[0].Amount)
	}
}

// A new reserve is appended with the factor the caller gives it.
func TestSupply_aNewStockIsAppended(t *testing.T) {
	coll := []health.Collateral{stock("NVDAc", 2e8, 180, 7000)}
	after := health.Supply(coll, stock("TSLAc", 4e8, 250, 6500))
	if len(after) != 2 || after[1].Symbol != "TSLAc" || after[1].Amount.Cmp(big.NewInt(4e8)) != 0 {
		t.Fatalf("after = %+v", after)
	}
}

// 10 NVDAc at $180, factor 70%: weighted $1,260. A new loan of $900 gives HF 1.4 exactly.
func TestHealthFactor_afterDepositAndBorrow_isExactlyTheLimit(t *testing.T) {
	coll := health.Supply(nil, stock("NVDAc", 10e8, 180, 7000))
	d := health.Borrow(health.Debt{Units: big.NewInt(0), Decimals: 6, PriceE8: big.NewInt(1e8)}, big.NewInt(900_000_000))
	eq(t, "hf", health.HealthFactor(coll, d), "7/5")
}
