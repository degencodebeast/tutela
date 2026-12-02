package weekend

import (
	"math/big"
	"testing"

	"tutela/backend/internal/loan"
)

func TestStress_pricesEachHeldStockReserveLowerAndLeavesUsdcFixed(t *testing.T) {
	// 10 NVDAc at 180 (factor 70%) = 1260 weighted; debt 1000 USD: HF 1.26 at no stress.
	in := inputs(stock("NVDAc", 10, 180, 7000))
	if got := loan.FormatHealthFactor(Stress(in, big.NewRat(0, 1))); got != "1.26" {
		t.Errorf("no move: %s", got)
	}
	// A 20% fall: price 144, weighted 1008, HF 1.008.
	if got := loan.FormatHealthFactor(Stress(in, big.NewRat(20, 1))); got != "1.00" {
		t.Errorf("20%% fall: %s", got)
	}
	// 12.5% fall: price 157.5, weighted 1102.5.
	if got := Stress(in, big.NewRat(125, 10)); got.Cmp(wad("1.1025")) != 0 {
		t.Errorf("12.5%% fall: %v", got)
	}
}

func TestStress_usdcCollateralStaysFixed(t *testing.T) {
	in := inputs(stock("NVDAc", 10, 180, 7000), usdc(500, 8000))
	if got := Stress(in, big.NewRat(20, 1)); got.Cmp(wad("1.408")) != 0 {
		t.Errorf("20%% fall with USDC: %v", got)
	}
}

func TestStress_noDebtGivesNothing(t *testing.T) {
	in := inputs(stock("NVDAc", 10, 180, 7000))
	in.Debt.Units = big.NewInt(0)
	if Stress(in, big.NewRat(10, 1)) != nil {
		t.Error("a loan with no debt has no health factor")
	}
}

func wad(s string) *big.Int {
	r, _ := new(big.Rat).SetString(s)
	r.Mul(r, big.NewRat(1e18, 1))
	return new(big.Int).Quo(r.Num(), r.Denom())
}
