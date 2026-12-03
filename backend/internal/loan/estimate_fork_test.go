package loan_test

import (
	"context"
	"math/big"
	"testing"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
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
	est, err := reader.ReadEstimate(ctx, borrower, 5, data.HealthFactor, fork.ArmedTarget)
	if err != nil {
		t.Fatalf("estimate: %v", err)
	}
	if est.Reason != "" || est.StockSold == nil {
		t.Fatalf("no estimate for the staged loan: %q", est.Reason)
	}

	result, err := keeper.ProtectOnce(ctx, client, cfg, borrower)
	if err != nil || result.RevertReason != "" {
		t.Fatalf("keeper: %v %+v", err, result)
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
