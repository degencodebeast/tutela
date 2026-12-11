package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

// The guard's dust rule (TutelaGuard.sol, _plan): minimumRepay = min(MIN_REPAY, liveDebt). When liveDebt - repay is under it and the whole
// live debt fits the slice cap, the allowance limit and the balance limit, the guard repays the whole live debt. The estimate must say so.
// Numbers are worked by hand: fee 10 bps, no tip, no pool fee, band 2.5%, minimum repay 5 USDC.
func dustParams() health.ProtectParams {
	return health.ProtectParams{FeeBps: 10, TipShareBps: 0, TipMaxBps: 0, PoolFeePpm: 0, BandCeilingBps: 250, MinRepayUSDC: big.NewInt(5_000000)}
}

// (a) A 1.15 USDC loan is under the minimum repay, so it is repaid in full. Price at the trigger P = 1.15 x 1.15 / (0.02 x 0.7) = 2645/28;
// the sale takes the repay and the fee, 1.15 x 1.001 = 1.15115 USDC, at P: 1.15115 / P tokens.
func TestEstimateProtect_loanUnderTheMinimumRepay_repaysTheWholeLoan(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 2_000_000, 150, 7000)}
	got := health.EstimateProtect(collateral, debt(1_150_000), "NVDAc", rat(t, "23/20"), rat(t, "5/4"), dustParams())
	if got.Reason != "" || !got.WholeLoan {
		t.Fatalf("reason %q whole loan %v, want the whole loan repaid", got.Reason, got.WholeLoan)
	}
	eq(t, "price at the trigger", got.PriceAtTrigger, "2645/28")
	eq(t, "repay", got.RepayUSD, "23/20")
	eq(t, "stock sold", got.StockSold, new(big.Rat).Quo(rat(t, "115115/100000"), rat(t, "2645/28")).RatString())
	if got.HealthFactorAfter != nil {
		t.Errorf("a loan repaid in full has no health factor after, got %s", got.HealthFactorAfter.FloatString(2))
	}
}

// (d) A 7 USDC loan, target 1.60: the repay to the target is 0.45 x 7 / (1.6 - 0.7 x 1.001/0.975) = 3.57, which would leave 3.43, under 5. So the
// whole 7 USDC is repaid. P = 1.15 x 7 / (0.5 x 0.7) = 23, so the sale takes 7 x 1.001 / 23 tokens.
func TestEstimateProtect_largerLoanWhereUnderTheMinimumWouldStay_repaysTheWholeLoan(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 50_000_000, 150, 7000)}
	got := health.EstimateProtect(collateral, debt(7_000_000), "NVDAc", rat(t, "23/20"), rat(t, "8/5"), dustParams())
	if got.Reason != "" || !got.WholeLoan {
		t.Fatalf("reason %q whole loan %v", got.Reason, got.WholeLoan)
	}
	eq(t, "repay", got.RepayUSD, "7")
	eq(t, "stock sold", got.StockSold, new(big.Rat).Quo(rat(t, "7007/1000"), rat(t, "23")).RatString())
}

// A loan where 5 USDC or more would stay is repaid in part, as before.
func TestEstimateProtect_largeLoan_staysAPartialRepay(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	got := health.EstimateProtect(collateral, debt(1000_000000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), dustParams())
	if got.Reason != "" || got.WholeLoan || got.HealthFactorAfter == nil {
		t.Errorf("reason %q whole loan %v after %v", got.Reason, got.WholeLoan, got.HealthFactorAfter)
	}
}

// (b) A 3 USDC loan, collateral 0.01 NVDAc, allowance 0.002 NVDAc. The repay to the target is r = 0.1 x 3 / (1.25 - 0.7 x 1.001/0.975) = 0.5646 USDC.
// The allowance limit is 0.002 x floor / need = 0.002 x (P x 0.975) / 1.001, P = 3.45 / 0.007: about 0.96 USDC. That covers the repay to
// the target but not the whole 3 USDC, so the repay stays the target repay: a partial repay, not a refusal and not the whole loan.
func TestEstimateProtect_allowanceCoversTheTargetRepayButNotTheWholeDebt_isAPartialRepay(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 1_000_000, 150, 7000)}
	p := dustParams()
	p.AllowanceUnits = big.NewInt(200_000)
	got := health.EstimateProtect(collateral, debt(3_000_000), "NVDAc", rat(t, "23/20"), rat(t, "5/4"), p)
	if got.Reason != "" || got.WholeLoan {
		t.Fatalf("reason %q whole loan %v, want a partial repay", got.Reason, got.WholeLoan)
	}
	k := new(big.Rat).Quo(rat(t, "1001/1000"), rat(t, "39/40"))
	den := new(big.Rat).Sub(rat(t, "5/4"), new(big.Rat).Mul(rat(t, "7/10"), k))
	want := new(big.Rat).Quo(rat(t, "3/10"), den)
	eq(t, "repay to the target", got.RepayUSD, want.RatString())
	if got.HealthFactorAfter == nil {
		t.Error("a partial repay has a health factor after")
	}
}

// (c) An allowance that cuts the repay under both the target repay and the minimum: the guard refuses (RepayBelowMinimum), so the estimate
// says it cannot act, with the smallest sale that would work.
func TestEstimateProtect_allowanceCutsUnderTheTargetAndTheMinimum_cannotAct(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 10_00000000, 150, 8000)}
	p := dustParams()
	p.AllowanceUnits = big.NewInt(1_000_000)
	got := health.EstimateProtect(collateral, debt(20_000_000), "NVDAc", rat(t, "6/5"), rat(t, "3/2"), p)
	if got.Reason == "" || got.RepayUSD != nil || got.WholeLoan || got.MinSlice == nil {
		t.Errorf("reason %q repay %v whole %v min slice %v", got.Reason, got.RepayUSD, got.WholeLoan, got.MinSlice)
	}
}

// The whole loan applies only when ALL three limits cover it: a slice cap under the debt keeps the repay partial.
func TestEstimateProtect_sliceCapUnderTheDebt_noWholeLoan(t *testing.T) {
	collateral := []health.Collateral{stock("NVDAc", 2_000_000, 150, 7000)}
	p := dustParams()
	p.SliceCapUSDC = big.NewInt(1_000_000) // 1 USDC cap, under the 1.15 USDC debt
	got := health.EstimateProtect(collateral, debt(1_150_000), "NVDAc", rat(t, "23/20"), rat(t, "5/4"), p)
	if got.WholeLoan {
		t.Errorf("a cap under the debt must not give the whole loan: %+v", got)
	}
}

// The dust rule compares in USDC UNITS, as the contract does (liveDebt - repay < min(MIN_REPAY, liveDebt), all in USDC units), not in dollars: with USDC at
// $1.01 or $0.99 the two differ. The repay to the target is set (by the target health factor) to leave 4.99 or 5.01 USDC units.
func priceTarget(t *testing.T, repayUnits, debtUnits, trigger, cf string, usdcPriceE8 int64) *big.Rat {
	t.Helper()
	// T = (t D - r cf k) / (D - r) with D and r in dollars, k = (1 + fee) / (1 - band): fee 10 bps, band 2.5%.
	price := new(big.Rat).SetFrac(big.NewInt(usdcPriceE8), big.NewInt(1e8))
	r := new(big.Rat).Mul(rat(t, repayUnits), price)
	d := new(big.Rat).Mul(rat(t, debtUnits), price)
	k := new(big.Rat).Quo(rat(t, "1001/1000"), rat(t, "39/40"))
	num := new(big.Rat).Sub(new(big.Rat).Mul(rat(t, trigger), d), new(big.Rat).Mul(new(big.Rat).Mul(r, rat(t, cf)), k))
	return num.Quo(num, new(big.Rat).Sub(d, r))
}

func TestEstimateProtect_dustRuleIsInUSDCUnits_notDollars(t *testing.T) {
	for _, c := range []struct {
		name       string
		priceE8    int64
		repayUnits string // USDC, leaves debt - repay
		wantWhole  bool
	}{
		{"USDC at 1.01: 4.99 units would stay (5.04 dollars): whole loan", 101_000_000, "5.01", true},
		{"USDC at 0.99: 5.01 units would stay (4.96 dollars): partial", 99_000_000, "4.99", false},
	} {
		t.Run(c.name, func(t *testing.T) {
			collateral := []health.Collateral{stock("NVDAc", 50_000_000, 150, 7000)}
			d := health.Debt{Units: big.NewInt(10_000_000), Decimals: 6, PriceE8: big.NewInt(c.priceE8)}
			target := priceTarget(t, c.repayUnits, "10", "23/20", "7/10", c.priceE8)
			got := health.EstimateProtect(collateral, d, "NVDAc", rat(t, "23/20"), target, dustParams())
			if got.Reason != "" || got.WholeLoan != c.wantWhole {
				t.Fatalf("reason %q whole loan %v, want %v", got.Reason, got.WholeLoan, c.wantWhole)
			}
		})
	}
}
