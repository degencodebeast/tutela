package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

// Hand-worked example. Debt 1,000 USD. 10 NVDAc at 150 USD with factor 80%: health factor 1.20 (the trigger).
// Fee 10 bps, tip 200 bps, pool fee 1,000 ppm: k = 1.021 / 0.999. Target 1.5.
// Repay r = D (G - T) / (G - cf k) = 300 / (1.5 - 0.8 k) = 439.64; the health factor after is the target exactly.
func TestEstimateProtect_atTheTrigger_matchesTheGuardsOwnFormula(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{
		FeeBps: 10, TipMaxBps: 200, PoolFeePpm: 1000,
	})
	if got.Reason != "" {
		t.Fatalf("no estimate: %s", got.Reason)
	}
	eq(t, "stock price at the trigger", got.PriceAtTrigger, "150")
	if s := got.RepayUSD.FloatString(2); s != "439.64" {
		t.Errorf("repay %s, want 439.64", s)
	}
	eq(t, "health factor after", got.HealthFactorAfter, "3/2")
	// Stock sold = repay x (1 + fee + tip) / (price x (1 - pool fee)) = 439.64 x 1.021 / (150 x 0.999) = 2.9954...
	if s := got.StockSold.FloatString(3); s != "2.995" {
		t.Errorf("stock sold %s, want 2.995", s)
	}
}

// The other collateral stays fixed: 300 USDC at 90% adds 270 weighted, so the stock price at the trigger falls.
// P_T = (T D - W_o) / (S cf) = (1,200 - 270) / 8 = 116.25.
func TestEstimateProtect_otherCollateralHeldFixed_changesThePriceAtTheTrigger(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000), usdc(300_000000, 9000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{FeeBps: 10, TipMaxBps: 200, PoolFeePpm: 1000})
	eq(t, "stock price at the trigger", got.PriceAtTrigger, "465/4")
}

// A loan that stays above the trigger with the stock at zero never needs the guard: no estimate, and the reason says so.
func TestEstimateProtect_loanAboveTheTriggerEvenAtZero_hasNoEstimate(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000), usdc(2000_000000, 9000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{FeeBps: 10, TipMaxBps: 200, PoolFeePpm: 1000})
	if got.Reason == "" || got.RepayUSD != nil {
		t.Errorf("want a reason and no figures, got %+v", got)
	}
}

// A slice cap below the repay to the target lowers the repay; the health factor after then stays under the target.
func TestEstimateProtect_sliceCapBelowTheRepay_lowersTheRepayAndTheHealthFactorAfter(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), health.ProtectParams{
		FeeBps: 10, TipMaxBps: 200, PoolFeePpm: 1000, SliceCapUSDC: big.NewInt(100_000000),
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
