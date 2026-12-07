package loan_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/loan"
)

func data(borrows, collateral int64) loan.AccountData {
	return loan.AccountData{BorrowCount: big.NewInt(borrows), ActiveCollateralCount: big.NewInt(collateral)}
}

// Debt 0 with stock still supplied is its own state: HasLoan stays false (every current reader keeps its meaning) and
// HasCollateral is true, so the loan page can keep the money panel for the withdraw.
func TestAccountFlags_noDebtWithCollateral_hasCollateralButNoLoan(t *testing.T) {
	cases := []struct {
		name                           string
		borrows, collateral            int64
		wantHasLoan, wantHasCollateral bool
	}{
		{"debt and collateral", 1, 2, true, false},
		{"debt only", 1, 0, true, false},
		{"no debt, collateral supplied", 0, 1, false, true},
		{"nothing", 0, 0, false, false},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			hasLoan, hasCollateral := loan.AccountFlags(data(c.borrows, c.collateral))
			if hasLoan != c.wantHasLoan || hasCollateral != c.wantHasCollateral {
				t.Fatalf("hasLoan %v hasCollateral %v, want %v %v", hasLoan, hasCollateral, c.wantHasLoan, c.wantHasCollateral)
			}
		})
	}
}
