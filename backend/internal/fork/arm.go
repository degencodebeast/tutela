package fork

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/rpcerr"
)

// guardRulesSlot is the storage slot of the guard's rules mapping (forge inspect TutelaGuard storageLayout). A fork
// test reads the rule back through ruleOf, so a layout change shows as a failing test.
const guardRulesSlot = 21

var (
	// ArmedTrigger and ArmedTarget are the page's default rule: 1.15 and 1.25.
	ArmedTrigger = big.NewInt(1.15e18)
	ArmedTarget  = big.NewInt(1.25e18)
	// ArmedAllowance is the whole collateral of a staged loan (10 NVDAc).
	ArmedAllowance = new(big.Int).Set(collateral)
)

// guardedStock is the reserve id of the stock the staged loans hold: NVDAc.
var guardedStock = nvdacID

// The two Aave calls of the approvals (the guard's own functions come from the shared config's ABI).
var armABI = mustABI(`[
 {"type":"function","name":"setUserPositionManager","inputs":[{"name":"positionManager","type":"address"},{"name":"approve","type":"bool"}],"outputs":[]},
 {"type":"function","name":"approveWithdraw","inputs":[{"name":"spoke","type":"address"},{"name":"reserveId","type":"uint256"},{"name":"spender","type":"address"},{"name":"amount","type":"uint256"}],"outputs":[]}]`)

// ArmGuard turns the guard on for a staged loan on the fork, with no signature. The setup call needs the borrower's
// signature, and an Anvil dev account cannot give one on Base (FORK_FACTS.md), so this writes the rule into the guard's
// storage and sends the three approvals that setup would make as direct calls from the impersonated borrower: the
// Giver and the Taker as position managers, and the guard's Taker withdraw allowance for the guarded stock (NVDAc).
// It checks the rule reads back through the guard's own ruleOf. Fork only; the same checks as StageLoan.
func ArmGuard(ctx context.Context, client *rpc.Client, cfg config.Config, borrower common.Address, trigger, target, allowance *big.Int) error {
	if cfg.Mode != config.ModeFork {
		return errors.New("arming runs only in fork mode")
	}
	if err := RequireAnvil(ctx, client); err != nil {
		return err
	}
	// The same second probe as the server's fork-mode check: only an Anvil node answers anvil_nodeInfo.
	var info json.RawMessage
	if err := client.CallContext(ctx, &info, "anvil_nodeInfo"); err != nil || len(info) == 0 || string(info) == "null" {
		return errors.New("the node does not answer anvil_nodeInfo; refusing to arm")
	}
	if err := client.CallContext(ctx, nil, "anvil_impersonateAccount", borrower); err != nil {
		return fmt.Errorf("impersonate borrower: %w", rpcerr.Safe(err))
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", borrower, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return fmt.Errorf("fund borrower gas: %w", rpcerr.Safe(err))
	}
	giver, err := guardAddress(ctx, client, cfg, "giver")
	if err != nil {
		return err
	}
	taker, err := guardAddress(ctx, client, cfg, "taker")
	if err != nil {
		return err
	}
	base := new(big.Int).SetBytes(crypto.Keccak256(common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(guardRulesSlot).Bytes(), 32)))
	// The rule struct: trigger, target, guarded stock, active.
	for i, word := range []*big.Int{trigger, target, guardedStock, big.NewInt(1)} {
		slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(int64(i))))
		if err := client.CallContext(ctx, nil, "anvil_setStorageAt", cfg.Guard, slot, common.BigToHash(word)); err != nil {
			return fmt.Errorf("write rule word %d: %w", i, rpcerr.Safe(err))
		}
	}
	for _, s := range []struct {
		to   common.Address
		name string
		args []any
	}{
		{cfg.Spoke, "setUserPositionManager", []any{giver, true}},
		{cfg.Spoke, "setUserPositionManager", []any{taker, true}},
		{taker, "approveWithdraw", []any{cfg.Spoke, guardedStock, cfg.Guard, allowance}},
	} {
		if err := send(ctx, client, borrower, s.to, armABI, s.name, s.args...); err != nil {
			return err
		}
	}
	// The storage write above emits no event. The keeper finds rules from the guard's RuleSet events, so the borrower
	// sets the same rule through setRule, which emits one.
	if err := send(ctx, client, borrower, cfg.Guard, cfg.GuardABI, "setRule", trigger, target); err != nil {
		return err
	}
	return checkRule(ctx, client, cfg, borrower, trigger)
}

func guardAddress(ctx context.Context, client *rpc.Client, cfg config.Config, method string) (common.Address, error) {
	data, err := cfg.GuardABI.Pack(method)
	if err != nil {
		return common.Address{}, err
	}
	var out hexutil.Bytes
	if err := client.CallContext(ctx, &out, "eth_call", map[string]any{"to": cfg.Guard, "data": hexutil.Bytes(data)}, "latest"); err != nil {
		return common.Address{}, fmt.Errorf("guard %s: %w", method, rpcerr.Safe(err))
	}
	if len(out) != 32 {
		return common.Address{}, fmt.Errorf("guard %s answered %d bytes", method, len(out))
	}
	return common.BytesToAddress(out), nil
}

// checkRule reads the rule back through the guard's ruleOf: active, on the guarded stock, with the trigger written.
func checkRule(ctx context.Context, client *rpc.Client, cfg config.Config, borrower common.Address, trigger *big.Int) error {
	input, err := cfg.GuardABI.Pack("ruleOf", borrower)
	if err != nil {
		return err
	}
	var out hexutil.Bytes
	if err := client.CallContext(ctx, &out, "eth_call", map[string]any{"to": cfg.Guard, "data": hexutil.Bytes(input)}, "latest"); err != nil {
		return fmt.Errorf("ruleOf: %w", rpcerr.Safe(err))
	}
	if len(out) != 128 ||
		new(big.Int).SetBytes(out[:32]).Cmp(trigger) != 0 ||
		new(big.Int).SetBytes(out[64:96]).Cmp(guardedStock) != 0 ||
		new(big.Int).SetBytes(out[96:128]).Sign() == 0 {
		return errors.New("the rule written into the guard does not read back through ruleOf: the storage slot of the rules changed")
	}
	return nil
}
