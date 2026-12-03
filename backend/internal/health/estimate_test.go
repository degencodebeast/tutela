package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

// Hand-worked example. Debt 1,000 USD. 10 NVDAc at 150 USD with factor 80%: health factor 1.20 (the trigger).
// Fee 10 bps, tip share 10 bps (above the minimum tip of 0.1 USDC here), pool fee 1,000 ppm: k = 1.002002 / 0.999 as the
// tip is a share of the repay. Target 1.5. Worked by hand outside the code: r = 442.578 USDC (the whole slice is sized at the floor, band 2.5%), stock sold 2.9594, health factor after 1.5157.
func TestEstimateProtect_atTheTrigger_matchesTheGuardsOwnFormula(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{
		FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250,
	})
	if got.Reason != "" {
		t.Fatalf("no estimate: %s", got.Reason)
	}
	eq(t, "stock price at the trigger", got.PriceAtTrigger, "150")
	if s := got.RepayUSD.FloatString(2); s != "442.58" {
		t.Errorf("repay %s, want 442.58", s)
	}
	if s := got.HealthFactorAfter.FloatString(4); s != "1.5157" {
		t.Errorf("health factor after %s, want 1.5157 (a little above the target 1.5)", s)
	}
	if s := got.StockSold.FloatString(4); s != "2.9594" {
		t.Errorf("stock sold %s, want 2.9594", s)
	}
}

// The other collateral stays fixed: 300 USDC at 90% adds 270 weighted, so the stock price at the trigger falls.
// P_T = (T D - W_o) / (S cf) = (1,200 - 270) / 8 = 116.25.
func TestEstimateProtect_otherCollateralHeldFixed_changesThePriceAtTheTrigger(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000), usdc(300_000000, 9000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250})
	eq(t, "stock price at the trigger", got.PriceAtTrigger, "465/4")
}

// A loan that stays above the trigger with the stock at zero never needs the guard: no estimate, and the reason says so.
func TestEstimateProtect_loanAboveTheTriggerEvenAtZero_hasNoEstimate(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000), usdc(2000_000000, 9000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250})
	if got.Reason == "" || got.RepayUSD != nil {
		t.Errorf("want a reason and no figures, got %+v", got)
	}
}

// A slice cap below the repay to the target lowers the repay; the health factor after then stays under the target.
func TestEstimateProtect_sliceCapBelowTheRepay_lowersTheRepayAndTheHealthFactorAfter(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{
		FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250, SliceCapUSDC: big.NewInt(100_000000),
	})
	eq(t, "repay", got.RepayUSD, "100")
	if !got.Capped || got.HealthFactorAfter.Cmp(rat(t, "3/2")) >= 0 || got.HealthFactorAfter.Cmp(rat(t, "6/5")) <= 0 {
		t.Errorf("capped %v, health factor after %s, want between the trigger and the target", got.Capped, got.HealthFactorAfter.FloatString(4))
	}
}

// Missing guarded stock in the loan: no estimate.
func TestEstimateProtect_stockNotInTheLoan_hasNoEstimate(t *testing.T) {
	got := health.EstimateProtect([]health.Collateral{stock("AAPLc", 10_00000000, 150, 8000)}, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{})
	if got.Reason == "" {
		t.Error("want a reason")
	}
}

// On a small repay the minimum tip would be a large share of the repay, so the 2% bound wins and the tip is 0.02 r. By hand:
// debt 100, loan at the trigger 1.2, target 1.3, factor 0.8, no fee, no pool fee: r = 100 x 0.1 / (1.3 - 0.8 x 1.02) = 20.66.
func TestEstimateProtect_tipBoundWinsOverTheMinimumTipOnASmallRepay(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 1_00000000, 150, 8000)}
	// Debt 100 USD; 1 NVDAc at 150 and factor 80% gives health factor 1.2 at 150: the price at the trigger is 150.
	got := health.EstimateProtect(collateral, debt(100_000000), "NVDAc", rat(t, "6/5"), rat(t, "13/10"), health.ProtectParams{
		FeeBps: 0, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 0, MinTipUSDC: big.NewInt(5_000000),
	})
	if s := got.RepayUSD.FloatString(1); s != "20.7" {
		t.Errorf("repay %s, want 20.7", s)
	}
}

// The guard caps the repay by the stock the allowance lets it withdraw: repay <= allowance x floor price / (1 + fee + largest tip).
// By hand: 1 NVDAc (allowance) x floor 146.25 (150 less the 2.5% band) / 1.0210 (fee 10 bps + tip bound 200 bps) = 143.24 USDC.
func TestEstimateProtect_allowanceCapsTheRepayLikeTheGuard(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	p := health.ProtectParams{FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250, MinRepayUSDC: big.NewInt(5_000000), AllowanceUnits: big.NewInt(1_00000000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), p)
	if got.Reason != "" || !got.Capped {
		t.Fatalf("reason %q capped %v, want a capped estimate", got.Reason, got.Capped)
	}
	if s := got.RepayUSD.FloatString(2); s != "143.24" {
		t.Errorf("repay %s, want 143.24", s)
	}
	if got.StockSold.Cmp(rat(t, "1")) > 0 {
		t.Errorf("stock sold %s is above the 1 NVDAc allowance", got.StockSold.FloatString(4))
	}
	if got.HealthFactorAfter.Cmp(rat(t, "3/2")) >= 0 {
		t.Errorf("health factor after %s, want under the target", got.HealthFactorAfter.FloatString(3))
	}
}

// Below one minimum slice the guard cannot act at all: no figures, and the reason says so. One minimum slice is the withdraw for the
// smallest repay: 5 x 1.0210 / 146.25 = 0.03491 NVDAc, so 0.01 NVDAc is too little and 0.04 NVDAc is enough.
func TestEstimateProtect_allowanceBelowOneMinimumSlice_hasNoEstimate(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	p := health.ProtectParams{FeeBps: 10, TipShareBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, BandCeilingBps: 250, MinRepayUSDC: big.NewInt(5_000000)}
	p.AllowanceUnits = big.NewInt(1_000000)
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), p)
	if got.Reason == "" || got.RepayUSD != nil || got.StockSold != nil || got.MinSlice == nil || got.MinSlice.FloatString(5) != "0.03491" {
		t.Errorf("reason %q repay %v min slice %v, want a reason, no figures and a minimum slice of 0.03491", got.Reason, got.RepayUSD, got.MinSlice)
	}
	p.AllowanceUnits = big.NewInt(4_000000)
	if got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), p); got.Reason != "" {
		t.Errorf("0.04 NVDAc gave %q", got.Reason)
	}
}
