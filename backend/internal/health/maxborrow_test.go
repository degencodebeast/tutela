package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

// hfAfterBorrow is the health factor with b more USDC units borrowed, by the same function the page's 1.40 check uses.
func hfAfterBorrow(c []health.Collateral, d health.Debt, b *big.Int) *big.Rat {
	return health.HealthFactor(c, health.Borrow(d, b))
}

// 10 NVDAc at $180 with factor 70% = $1,260 weighted. At 1.40 the debt may be $900.
func TestMaxBorrow_exactLimit_passesAndOneMoreUnitFails(t *testing.T) {
	c := []health.Collateral{stock("NVDAc", 10e8, 180, 7000)}
	limit := rat(t, "7/5") // 1.40
	b := health.MaxBorrow(c, debt(0), limit)
	if b.Cmp(big.NewInt(900_000_000)) != 0 {
		t.Fatalf("max borrow %s, want 900000000", b)
	}
	if hfAfterBorrow(c, debt(0), b).Cmp(limit) < 0 {
		t.Errorf("the max itself must pass the 1.40 check")
	}
	if hfAfterBorrow(c, debt(0), new(big.Int).Add(b, big.NewInt(1))).Cmp(limit) >= 0 {
		t.Errorf("one unit more must fail the 1.40 check")
	}
}

func TestMaxBorrow_existingDebtCountsAgainstTheLimit(t *testing.T) {
	c := []health.Collateral{stock("NVDAc", 10e8, 180, 7000)}
	b := health.MaxBorrow(c, debt(100_000_000), rat(t, "7/5"))
	if b.Cmp(big.NewInt(800_000_000)) != 0 {
		t.Fatalf("max borrow %s, want 800000000", b)
	}
}

// A loan that does not divide evenly: the answer is cut down, never up, and still the largest that passes.
func TestMaxBorrow_unevenPrices_isTheLargestThatPasses(t *testing.T) {
	c := []health.Collateral{
		{Symbol: "NVDAc", Stock: true, Amount: big.NewInt(1_921_362), Decimals: 8, PriceE8: big.NewInt(12_742_826_184), FactorBps: 7000},
		usdc(33_333_333, 8500),
	}
	for _, d := range []int64{0, 1, 7_654_321} {
		for _, lim := range []string{"7/5", "141/100"} {
			limit := rat(t, lim)
			b := health.MaxBorrow(c, debt(d), limit)
			if b.Sign() < 0 {
				t.Fatalf("negative %s", b)
			}
			if b.Sign() > 0 && hfAfterBorrow(c, debt(d), b).Cmp(limit) < 0 {
				t.Errorf("debt %d limit %s: %s units fails the limit", d, lim, b)
			}
			if hfAfterBorrow(c, debt(d), new(big.Int).Add(b, big.NewInt(1))).Cmp(limit) >= 0 {
				t.Errorf("debt %d limit %s: %s is not the largest", d, lim, b)
			}
		}
	}
}

func TestMaxBorrow_aMarginLimitGivesLessThanTheSiteLimit(t *testing.T) {
	c := []health.Collateral{stock("NVDAc", 10e8, 180, 7000)}
	site := health.MaxBorrow(c, debt(0), rat(t, "7/5"))
	margin := health.MaxBorrow(c, debt(0), rat(t, "141/100"))
	if margin.Cmp(site) >= 0 {
		t.Fatalf("margin %s should be under %s", margin, site)
	}
	if hfAfterBorrow(c, debt(0), margin).Cmp(rat(t, "7/5")) < 0 {
		t.Errorf("the margin amount must pass the 1.40 check")
	}
}

func TestMaxBorrow_noCollateralOrAlreadyOverLimit_isZero(t *testing.T) {
	if b := health.MaxBorrow(nil, debt(0), rat(t, "7/5")); b.Sign() != 0 {
		t.Errorf("no collateral: %s", b)
	}
	c := []health.Collateral{stock("NVDAc", 10e8, 180, 7000)}
	if b := health.MaxBorrow(c, debt(2_000_000_000), rat(t, "7/5")); b.Sign() != 0 {
		t.Errorf("already over: %s", b)
	}
}

// A debt token with 18 decimals: the units are scaled by 1e18, and the limit is exact there too.
func TestMaxBorrow_aDebtTokenWith18Decimals_isExact(t *testing.T) {
	c := []health.Collateral{stock("NVDAc", 10e8, 180, 7000)}
	d := health.Debt{Units: big.NewInt(0), Decimals: 18, PriceE8: big.NewInt(1e8)}
	limit := rat(t, "7/5")
	b := health.MaxBorrow(c, d, limit)
	want, _ := new(big.Int).SetString("900000000000000000000", 10) // 900 tokens
	if b.Cmp(want) != 0 {
		t.Fatalf("max borrow %s, want %s", b, want)
	}
	if hfAfterBorrow(c, d, b).Cmp(limit) < 0 || hfAfterBorrow(c, d, new(big.Int).Add(b, big.NewInt(1))).Cmp(limit) >= 0 {
		t.Errorf("not the largest that passes")
	}
	// An uneven price: still the largest unit.
	d.PriceE8 = big.NewInt(99_987_654)
	b = health.MaxBorrow(c, d, limit)
	if hfAfterBorrow(c, d, b).Cmp(limit) < 0 || hfAfterBorrow(c, d, new(big.Int).Add(b, big.NewInt(1))).Cmp(limit) >= 0 {
		t.Errorf("uneven price: %s is not the largest that passes", b)
	}
}
