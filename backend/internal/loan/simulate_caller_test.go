package loan_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// The guard pays its tip to the caller, and USDC refuses a transfer to the zero address. On an armed loan under its
// trigger: a check from the zero address fails (the bug), the fixed check caller passes, and a wallet address passes.
func TestSimulateProtect_zeroAddressCallerFails_fixedCallerAndWalletPass_onFork(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatal(err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatal(err)
	}
	eth := ethclient.NewClient(client)
	reason, err := loan.SimulateProtect(ctx, eth, cfg, common.Address{}, borrower)
	if err != nil || !strings.Contains(reason, "transfer to the zero address") {
		t.Errorf("zero-address caller: reason %q err %v, want the USDC zero-address refusal", reason, err)
	}
	for name, caller := range map[string]common.Address{"fixed check caller": loan.SimulationCaller(), "wallet": forktest.FreshAddress(t)} {
		if reason, err := loan.SimulateProtect(ctx, eth, cfg, caller, borrower); err != nil || reason != "" {
			t.Errorf("%s: reason %q err %v, want the call to pass", name, reason, err)
		}
	}
	// The fixed caller is no contract and no precompile (0x01 to 0x0a, 0x100 on Base).
	if code, err := eth.CodeAt(ctx, loan.SimulationCaller(), nil); err != nil || len(code) != 0 {
		t.Errorf("fixed caller has code (%d bytes, err %v)", len(code), err)
	}
	if loan.SimulationCaller().Big().Cmp(common.Big256) <= 0 {
		t.Errorf("fixed caller %s is in the precompile range", loan.SimulationCaller())
	}
}
