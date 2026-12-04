package loan_test

import (
	"context"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
	"tutela/backend/internal/loan"
)

// R35 tolerance: the estimate of the stock sold is within 2% of the stock a real protect sold (start value).
const estimateTolerance = 0.02

// R35 (seam 2): the setup estimate against a real protect on the fork. The staged loan sits at its own health factor, so
// the estimate is asked for "the price where the loan reaches the trigger" with the trigger equal to that health factor:
// the stock price at the trigger is the price now, the same state the real protect acts on. The real protect is the
// keeper's, through the deployed guard. The stock the estimate says the sale takes is compared with the Receipt's stockSold.
func TestReadEstimate_matchesARealProtectOnTheFork_withinTheTolerance(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	data, err := loan.ReadAccountData(ctx, ethclient.NewClient(client), cfg.Spoke, borrower)
	if err != nil {
		t.Fatal(err)
	}
	reader := loan.NewReader(client, cfg)
	est, err := reader.ReadEstimate(ctx, borrower, 5, data.HealthFactor, fork.ArmedTarget, nil)
	if err != nil {
		t.Fatalf("estimate: %v", err)
	}
	if est.Reason != "" || est.StockSold == nil {
		t.Fatalf("no estimate for the staged loan: %q", est.Reason)
	}

	rig := keepertest.New(t, client, cfg)
	if err := rig.Keeper.Tick(ctx); err != nil {
		t.Fatalf("keeper: %v", err)
	}
	if st := rig.Keeper.Status(borrower); st.Kind != keeper.KindProtected {
		t.Fatalf("keeper status %+v, want a mined protect; log:\n%s", st, rig.Logs.Text())
	}
	receipts, err := reader.Receipts(ctx, borrower)
	if err != nil || len(receipts) != 1 {
		t.Fatalf("receipts %d: %v", len(receipts), err)
	}
	rc := receipts[0]

	soldUnits := new(big.Rat).Mul(est.StockSold, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(est.StockDecimals)), nil)))
	estimated, _ := soldUnits.Float64()
	real, _ := new(big.Rat).SetInt(rc.StockSold).Float64()
	diff := (estimated - real) / real
	if diff < 0 {
		diff = -diff
	}
	t.Logf("stock sold: estimate %.0f units, real %s units, difference %.3f%%; repay: estimate %s USD, real %s USDC units; health factor after: estimate %s, real %s",
		estimated, rc.StockSold, diff*100, est.RepayUSD.FloatString(2), rc.Repay, est.HealthFactorAfter.FloatString(3), loan.FormatHealthFactor(rc.HealthFactor))
	if diff > estimateTolerance {
		t.Errorf("estimate %.0f vs real %s units: %.2f%% apart, tolerance %.0f%%", estimated, rc.StockSold, diff*100, estimateTolerance*100)
	}
}

// The allowance the user types caps the estimate as it caps the guard: 0.01 NVDAc is below one minimum slice of the staged
// loan, so there are no figures and the reason says the guard cannot act at this allowance (the gate's steps, on the fork).
func TestReadEstimate_allowanceBelowOneMinimumSlice_hasNoFigures_onFork(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	data, err := loan.ReadAccountData(ctx, ethclient.NewClient(client), cfg.Spoke, borrower)
	if err != nil {
		t.Fatal(err)
	}
	reader := loan.NewReader(client, cfg)
	small, err := reader.ReadEstimate(ctx, borrower, 5, data.HealthFactor, fork.ArmedTarget, big.NewInt(1_000_000)) // 0.01 NVDAc
	if err != nil {
		t.Fatal(err)
	}
	if small.RepayUSD != nil || small.StockSold != nil || !strings.Contains(small.Reason, "cannot act at this allowance") {
		t.Errorf("0.01 NVDAc: reason %q repay %v, want no figures", small.Reason, small.RepayUSD)
	}
	t.Log(small.Reason)
	whole, err := reader.ReadEstimate(ctx, borrower, 5, data.HealthFactor, fork.ArmedTarget, big.NewInt(10_00000000)) // 10 NVDAc
	if err != nil || whole.Reason != "" || whole.StockSold == nil {
		t.Errorf("10 NVDAc: %v reason %q", err, whole.Reason)
	}
}

// The real guard agrees with the estimate: armed with an allowance of 0.01 NVDAc (below one minimum slice), protect on a
// loan under its trigger is refused, nothing is sent, and no receipt exists.
func TestRealGuard_refusesAProtectAtAnAllowanceBelowOneMinimumSlice_onFork(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, big.NewInt(1_000_000)); err != nil {
		t.Fatalf("arm: %v", err)
	}
	rig := keepertest.New(t, client, cfg)
	nonce, _ := ethclient.NewClient(client).NonceAt(ctx, rig.Address, nil)
	if err := rig.Keeper.Tick(ctx); err != nil {
		t.Fatal(err)
	}
	if st := rig.Keeper.Status(borrower); st.Kind != keeper.KindNeedsYou {
		t.Fatalf("keeper status %+v, want needs you (allowance below one minimum slice)", st)
	}
	if after, _ := ethclient.NewClient(client).NonceAt(ctx, rig.Address, nil); after != nonce {
		t.Fatal("the keeper sent a transaction")
	}
	// The guard itself refuses the same call: simulated directly, it reverts RepayBelowMinimum.
	res, err := rig.Chain.Simulate(ctx, borrower, false, loan.LargestRepay)
	if err != nil || res.OK || res.Name != "RepayBelowMinimum" {
		t.Fatalf("simulation %+v err %v, want the guard's RepayBelowMinimum", res, err)
	}
	t.Logf("the guard refuses: %s", res.Reason)
	receipts, err := loan.NewReader(client, cfg).Receipts(ctx, borrower)
	if err != nil || len(receipts) != 0 {
		t.Errorf("%d receipts (%v), want none", len(receipts), err)
	}
}
