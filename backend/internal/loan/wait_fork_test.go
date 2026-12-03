package loan_test

import (
	"context"
	"math/big"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// guardBudgetsSlot is the storage slot of TutelaGuard._budgets (forge inspect TutelaGuard storageLayout). The test reads
// the budget back through budgetOf, so a layout change shows as a failing test.
const guardBudgetsSlot = 24

// writeBudget sets the borrower's volume budget in the guard's storage on the fork, and reads it back through budgetOf.
func writeBudget(t *testing.T, client *rpc.Client, cfg config.Config, borrower common.Address, windowStart, repaid, cooldownEnds uint64) {
	t.Helper()
	ctx := context.Background()
	base := new(big.Int).SetBytes(crypto.Keccak256(common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(guardBudgetsSlot).Bytes(), 32)))
	for i, word := range []uint64{windowStart, repaid, cooldownEnds} {
		slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(int64(i))))
		if err := client.CallContext(ctx, nil, "anvil_setStorageAt", cfg.Guard, slot, common.BigToHash(new(big.Int).SetUint64(word))); err != nil {
			t.Fatalf("write budget word %d: %v", i, err)
		}
	}
	input, err := cfg.GuardABI.Pack("budgetOf", borrower)
	if err != nil {
		t.Fatal(err)
	}
	var out hexutil.Bytes
	if err := client.CallContext(ctx, &out, "eth_call", map[string]any{"to": cfg.Guard, "data": hexutil.Bytes(input)}, "latest"); err != nil {
		t.Fatal(err)
	}
	if len(out) != 96 || new(big.Int).SetBytes(out[:32]).Uint64() != windowStart || new(big.Int).SetBytes(out[32:64]).Uint64() != repaid || new(big.Int).SetBytes(out[64:]).Uint64() != cooldownEnds {
		t.Fatalf("the budget written does not read back through budgetOf: the storage slot of the budgets changed (%x)", []byte(out))
	}
}

func chainNow(t *testing.T, client *rpc.Client) uint64 {
	t.Helper()
	var head struct{ Timestamp hexutil.Uint64 }
	if err := client.CallContext(context.Background(), &head, "eth_getBlockByNumber", "latest", false); err != nil {
		t.Fatal(err)
	}
	return uint64(head.Timestamp)
}

// armedLoan is a staged loan under its trigger with the guard armed: protect would run unless a wait holds it.
func armedLoan(t *testing.T) (*rpc.Client, config.Config, common.Address) {
	t.Helper()
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	return client, cfg, borrower
}

// Ticket 11's refusal InCooldown: the guard view says waiting, with the cooldown end the contract holds, never stuck.
func TestReadGuard_inCooldown_isWaitingWithTheCooldownEnd_onFork(t *testing.T) {
	client, cfg, borrower := armedLoan(t)
	end := chainNow(t, client) + 900
	writeBudget(t, client, cfg, borrower, 0, 0, end)

	view, err := loan.NewReader(client, cfg).ReadGuard(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	if view.Status.Kind != loan.StatusWaiting || view.Wait == nil || view.Wait.Kind != loan.WaitCooldown || view.Wait.EndsAt != end {
		t.Fatalf("status %s wait %+v, want waiting for the cooldown that ends at %d", view.Status.Kind, view.Wait, end)
	}
	if view.StuckReason != "" || view.ProtectPreview != nil {
		t.Errorf("stuck reason %q preview %+v, want none", view.StuckReason, view.ProtectPreview)
	}
}

// Ticket 11's refusal WindowBudgetUsed with no budget left: waiting for the next window, at the window start plus
// BUDGET_WINDOW, with a budget left of 0.
func TestReadGuard_windowBudgetUsed_isWaitingForTheNextWindow_onFork(t *testing.T) {
	client, cfg, borrower := armedLoan(t)
	eth := ethclient.NewClient(client)
	capUnits := readCap(t, eth, cfg)
	start := chainNow(t, client)
	writeBudget(t, client, cfg, borrower, start, capUnits.Uint64(), 0)

	view, err := loan.NewReader(client, cfg).ReadGuard(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	window := 2 * time.Minute
	if view.Status.Kind != loan.StatusWaiting || view.Wait == nil || view.Wait.Kind != loan.WaitWindow {
		t.Fatalf("status %s wait %+v, want waiting for the window", view.Status.Kind, view.Wait)
	}
	if view.Wait.EndsAt != start+uint64(window.Seconds()) || view.Wait.BudgetLeft.Sign() != 0 {
		t.Errorf("window ends %d budget left %s, want %d and 0", view.Wait.EndsAt, view.Wait.BudgetLeft, start+uint64(window.Seconds()))
	}
}

// WindowBudgetUsed with 6 USDC left (above the 5 USDC minimum repay): the budget left is shown as 6 USDC.
func TestReadGuard_windowBudgetWithSixUsdcLeft_carriesTheBudgetLeft_onFork(t *testing.T) {
	client, cfg, borrower := armedLoan(t)
	eth := ethclient.NewClient(client)
	capUnits := readCap(t, eth, cfg)
	left := big.NewInt(6_000_000)
	writeBudget(t, client, cfg, borrower, chainNow(t, client), new(big.Int).Sub(capUnits, left).Uint64(), 0)

	view, err := loan.NewReader(client, cfg).ReadGuard(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	if view.Wait == nil || view.Wait.Kind != loan.WaitWindow || view.Wait.BudgetLeft.Cmp(left) != 0 {
		t.Fatalf("wait %+v, want the window with 6,000,000 units left", view.Wait)
	}
	if view.Limits.MinRepay.Cmp(big.NewInt(5_000_000)) != 0 {
		t.Errorf("minimum repay %s, the page reads it from the contract and the contract says 5 USDC", view.Limits.MinRepay)
	}
}

func readCap(t *testing.T, eth *ethclient.Client, cfg config.Config) *big.Int {
	t.Helper()
	input, err := cfg.GuardABI.Pack("sliceCap", big.NewInt(5))
	if err != nil {
		t.Fatal(err)
	}
	out, err := eth.CallContract(context.Background(), ethereumCall(cfg.Guard, input), nil)
	if err != nil {
		t.Fatal(err)
	}
	return new(big.Int).SetBytes(out)
}

func ethereumCall(to common.Address, data []byte) ethereum.CallMsg {
	return ethereum.CallMsg{To: &to, Data: data}
}
