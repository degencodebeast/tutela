package loan_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/loan"
)

func n(v int64) *big.Int { return big.NewInt(v) }

// healthy is a guard that is on, with every check passing.
func healthy() loan.StatusInput {
	return loan.StatusInput{
		RuleActive: true, GiverApproved: true, TakerApproved: true,
		AllowanceLeft: n(1000), Supplied: n(1000), MinSlice: n(100),
	}
}

func TestStatus_orderFirstMatchWins(t *testing.T) {
	cases := []struct {
		name string
		edit func(*loan.StatusInput)
		want loan.StatusKind
	}{
		{"all fine", func(*loan.StatusInput) {}, loan.StatusOn},
		{"rule off", func(i *loan.StatusInput) { i.RuleActive = false; i.AllowanceLeft = n(0) }, loan.StatusOff},
		{"allowance 0 wins over removed approvals", func(i *loan.StatusInput) { i.AllowanceLeft = n(0); i.TakerApproved = false }, loan.StatusStopped},
		{"giver removed", func(i *loan.StatusInput) { i.GiverApproved = false }, loan.StatusApprovalsRemoved},
		{"taker removed wins over low stock", func(i *loan.StatusInput) { i.TakerApproved = false; i.Supplied = n(1) }, loan.StatusApprovalsRemoved},
		{"stock below one minimum slice wins over low allowance", func(i *loan.StatusInput) { i.Supplied = n(99); i.AllowanceLeft = n(99) }, loan.StatusNotEnoughStock},
		{"allowance below one minimum slice", func(i *loan.StatusInput) { i.AllowanceLeft = n(99) }, loan.StatusAllowanceTooLow},
		{"exactly one minimum slice is enough", func(i *loan.StatusInput) { i.AllowanceLeft = n(100); i.Supplied = n(100) }, loan.StatusOn},
		{"low allowance wins over a market cause", func(i *loan.StatusInput) { i.AllowanceLeft = n(99); i.PausedStock = "NVDAc" }, loan.StatusAllowanceTooLow},
		{"paused stock", func(i *loan.StatusInput) { i.PausedStock = "NVDAc" }, loan.StatusStockPaused},
		{"price too old", func(i *loan.StatusInput) { i.OldFeedStock = "AAPLc" }, loan.StatusPricesTooOld},
		{"paused wins over old price", func(i *loan.StatusInput) { i.PausedStock = "NVDAc"; i.OldFeedStock = "AAPLc" }, loan.StatusStockPaused},
		{"other market cause", func(i *loan.StatusInput) { i.StuckReason = "PriceBelowFloor()" }, loan.StatusStuck},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			in := healthy()
			c.edit(&in)
			if got := loan.Status(in).Kind; got != c.want {
				t.Fatalf("got %s, want %s", got, c.want)
			}
		})
	}
}

func TestStatus_guardOnOnlyWhenNothingElseHolds(t *testing.T) {
	in := healthy()
	if loan.Status(in).Kind != loan.StatusOn {
		t.Fatal("setup of the test: healthy must be on")
	}
	for name, edit := range map[string]func(*loan.StatusInput){
		"paused":    func(i *loan.StatusInput) { i.PausedStock = "x" },
		"old":       func(i *loan.StatusInput) { i.OldFeedStock = "x" },
		"stuck":     func(i *loan.StatusInput) { i.StuckReason = "x" },
		"no giver":  func(i *loan.StatusInput) { i.GiverApproved = false },
		"no taker":  func(i *loan.StatusInput) { i.TakerApproved = false },
		"few stock": func(i *loan.StatusInput) { i.Supplied = n(0) },
		"few allow": func(i *loan.StatusInput) { i.AllowanceLeft = n(1) },
		"rule off":  func(i *loan.StatusInput) { i.RuleActive = false },
	} {
		in := healthy()
		edit(&in)
		if loan.Status(in).Kind == loan.StatusOn {
			t.Errorf("%s: status is Guard on", name)
		}
	}
}

// 5 USDC minimum repay, tip 2% and fee 0.1% of the repay, band 2.5%: need 5.105 USDC; at a stock price of
// $200 and USDC $1 that is 5.105 / 0.975 / 200 = 0.02617948... stock, rounded up (8 decimals).
func TestMinSlice(t *testing.T) {
	got := loan.MinSlice(n(1_000_000_000), n(1e8), n(200e8), n(1e6), n(1e8))
	if want := n(2_617_949); got.Cmp(want) != 0 {
		t.Fatalf("got %s, want %s", got, want)
	}
}

func TestMinSlice_smallDebtLowersTheRepay(t *testing.T) {
	// Live debt 1 USDC: the minimum repay is the live debt, so the slice is a fifth of the 5 USDC case.
	big5 := loan.MinSlice(n(1_000_000_000), n(1e8), n(200e8), n(1e6), n(1e8))
	one := loan.MinSlice(n(1_000_000), n(1e8), n(200e8), n(1e6), n(1e8))
	// Each slice rounds up by under one unit, so five times the small slice is within 5 units of the large one.
	diff := new(big.Int).Sub(new(big.Int).Mul(one, n(5)), big5)
	if diff.CmpAbs(n(5)) > 0 {
		t.Fatalf("one USDC slice %s is not a fifth of %s", one, big5)
	}
}
