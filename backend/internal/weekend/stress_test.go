package weekend

import (
	"math/big"
	"testing"

	"tutela/backend/internal/gap"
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

func TestStressFromResult_isTheLargestFallOfTheCommittedResultAsAPositivePercent(t *testing.T) {
	res := gap.Result{
		Window:      gap.ResultWindow{Text: "test window text"},
		Largest:     gap.ResultLargest{Symbol: "AAA", Percent: "2.80"},
		LargestFall: gap.ResultLargest{Symbol: "BBB", Percent: "-2.62"},
	}
	move, ok := StressFromResult(res)()
	if !ok || move.Percent.Cmp(rat("2.62")) != 0 || move.Window != "test window text" {
		t.Errorf("move = %+v, ok = %v", move, ok)
	}
}

func TestStressFromResult_noFallOrBadNumberGivesNoMove(t *testing.T) {
	for _, pct := range []string{"", "0.00", "1.5", "not a number", "-100", "-150"} {
		res := gap.Result{Window: gap.ResultWindow{Text: "w"}, LargestFall: gap.ResultLargest{Percent: pct}}
		if _, ok := StressFromResult(res)(); ok {
			t.Errorf("fall %q gave a move", pct)
		}
	}
}

func TestStressFromResult_theEmbeddedResultGivesTheLargestFall(t *testing.T) {
	res, err := gap.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	move, ok := StressFromResult(res)()
	if !ok || "-"+move.Percent.FloatString(2) != res.LargestFall.Percent || move.Window != res.Window.Text {
		t.Errorf("move %+v for fall %+v", move, res.LargestFall)
	}
}
