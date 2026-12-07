// Package fork stages state on the local Anvil copy of Base. Every function here first checks that the
// node is Anvil, and sends transactions only from Anvil's unlocked dev accounts or impersonated addresses:
// no key is read or held.
package fork

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/rpcerr"
)

var (
	// BorrowerAccount is Anvil dev account 2; the stage command puts its loan there.
	BorrowerAccount = common.HexToAddress("0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC")

	// StagedHealthFactor puts the staged loan under the default trigger 1.15. Interest accrues with wall time and the page rounds the health factor down, so the target is 1.105: the page shows 1.10 at staging and keeps a value in the page tests range (1.09 to 1.11, web/e2e/stagedHealth.ts) for some minutes after.
	StagedHealthFactor = big.NewInt(1.105e18)

	hub        = common.HexToAddress("0xa4d5947Eb727A052bae69C593FfC84247EC9864E")
	nvdac      = common.HexToAddress("0xb20000000000000000000078ee7ce2fE4908108C")
	nvdacID    = big.NewInt(5)
	usdcID     = big.NewInt(7)
	collateral = big.NewInt(10e8) // 10 NVDAc
	probe      = big.NewInt(10e6) // 10 USDC
)

const sendGas = 3_000_000

var tokenABI = mustABI(`[
 {"type":"function","name":"mint","inputs":[{"name":"to","type":"address"},{"name":"amount","type":"uint256"}],"outputs":[]},
 {"type":"function","name":"approve","inputs":[{"name":"spender","type":"address"},{"name":"amount","type":"uint256"}],"outputs":[{"type":"bool"}]}]`)

var spokeWriteABI = mustABI(`[
 {"type":"function","name":"supply","inputs":[{"name":"reserveId","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"onBehalfOf","type":"address"}],"outputs":[{"type":"uint256"},{"type":"uint256"}]},
 {"type":"function","name":"borrow","inputs":[{"name":"reserveId","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"onBehalfOf","type":"address"}],"outputs":[{"type":"uint256"},{"type":"uint256"}]},
 {"type":"function","name":"setUsingAsCollateral","inputs":[{"name":"reserveId","type":"uint256"},{"name":"usingAsCollateral","type":"bool"},{"name":"onBehalfOf","type":"address"}],"outputs":[]}]`)

// RequireAnvil fails unless the node is a local Anvil instance.
func RequireAnvil(ctx context.Context, client *rpc.Client) error {
	var version string
	if err := client.CallContext(ctx, &version, "web3_clientVersion"); err != nil {
		return errors.New("cannot read the node version")
	}
	if !strings.Contains(strings.ToLower(version), "anvil") {
		return errors.New("the node is not a local Anvil fork; refusing to send")
	}
	return nil
}

// Wait sets how Send polls for a receipt: one poll every Interval, for at most Cap, and never past the caller's deadline.
type Wait struct {
	Interval time.Duration
	Cap      time.Duration
}

// DefaultWait polls every 100 ms for up to 60 s: a fork under load can take well over 5 s for a borrow.
var DefaultWait = Wait{Interval: 100 * time.Millisecond, Cap: 60 * time.Second}

// Send sends one transaction from an Anvil dev account or an impersonated address and waits for a successful receipt, with DefaultWait.
func Send(ctx context.Context, client *rpc.Client, from, to common.Address, data []byte) (common.Hash, error) {
	return SendWait(ctx, client, from, to, data, DefaultWait)
}

// SendWait is Send with its own wait. The wait ends at the earlier of the caller's deadline and w.Cap, and a
// cancelled context ends it at once. A reverted receipt fails at once; a missing receipt fails after the wait.
func SendWait(ctx context.Context, client *rpc.Client, from, to common.Address, data []byte, w Wait) (common.Hash, error) {
	if w.Interval <= 0 {
		w.Interval = DefaultWait.Interval
	}
	if err := RequireAnvil(ctx, client); err != nil {
		return common.Hash{}, err
	}
	var hash common.Hash
	// A fixed gas limit: Anvil's estimate on a fork can come out short for the spoke's calls.
	tx := map[string]any{"from": from, "to": to, "data": hexutil.Bytes(data), "gas": hexutil.Uint64(sendGas)}
	if err := client.CallContext(ctx, &hash, "eth_sendTransaction", tx); err != nil {
		return common.Hash{}, rpcerr.Safe(err)
	}
	eth := ethclient.NewClient(client)
	start := time.Now()
	waitCtx, cancel := context.WithTimeout(ctx, w.Cap)
	defer cancel()
	ticker := time.NewTicker(w.Interval)
	defer ticker.Stop()
	for {
		receipt, err := eth.TransactionReceipt(waitCtx, hash)
		switch {
		case err == nil:
			if receipt.Status != types.ReceiptStatusSuccessful {
				return hash, fmt.Errorf("transaction %s reverted", hash.Hex())
			}
			return hash, nil
		case waitCtx.Err() != nil:
		case !errors.Is(err, ethereum.NotFound):
			return hash, rpcerr.Safe(err)
		}
		select {
		case <-waitCtx.Done():
			return hash, fmt.Errorf("no receipt for %s (waited %s): %w", hash.Hex(), time.Since(start).Round(time.Millisecond), waitCtx.Err())
		case <-ticker.C:
		}
	}
}

// StageLoan gives the borrower a loan on the fork: 10 NVDAc as collateral (through the fork-only stand-in
// token) and a USDC debt sized to the target health factor. If the borrower already has a loan, it is kept.
// The borrower is impersonated on Anvil and given gas money, so any address works.
func StageLoan(ctx context.Context, client *rpc.Client, root string, cfg config.Config, borrower common.Address, targetHF *big.Int) (common.Address, error) {
	return StageLoanWith(ctx, client, root, cfg, borrower, targetHF, collateral)
}

// StageLoanWith is StageLoan with the collateral amount (NVDAc units, 8 decimals) chosen by the caller: a small loan for the
// zero-tip case, for example. The debt is still sized to the target health factor.
func StageLoanWith(ctx context.Context, client *rpc.Client, root string, cfg config.Config, borrower common.Address, targetHF, collateral *big.Int) (common.Address, error) {
	if cfg.Mode != config.ModeFork {
		return common.Address{}, errors.New("staging runs only in fork mode")
	}
	if err := RequireAnvil(ctx, client); err != nil {
		return common.Address{}, err
	}
	if err := client.CallContext(ctx, nil, "anvil_impersonateAccount", borrower); err != nil {
		return common.Address{}, fmt.Errorf("impersonate borrower: %w", rpcerr.Safe(err))
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", borrower, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return common.Address{}, fmt.Errorf("fund borrower gas: %w", rpcerr.Safe(err))
	}
	hf, borrows, err := accountData(ctx, client, cfg, borrower)
	if err != nil {
		return common.Address{}, err
	}
	if borrows.Sign() > 0 {
		return borrower, nil
	}

	code, err := standInCode(root)
	if err != nil {
		return common.Address{}, err
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", nvdac, hexutil.Bytes(code)); err != nil {
		return common.Address{}, fmt.Errorf("set stand-in token code: %w", rpcerr.Safe(err))
	}
	maxUint := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))
	steps := []struct {
		to   common.Address
		abi  abi.ABI
		name string
		args []any
	}{
		// The hub checks its token balance against its own books, which the stand-in starts without.
		{nvdac, tokenABI, "mint", []any{hub, big.NewInt(1e18)}},
		{nvdac, tokenABI, "mint", []any{borrower, collateral}},
		{nvdac, tokenABI, "approve", []any{cfg.Spoke, maxUint}},
		{cfg.Spoke, spokeWriteABI, "supply", []any{nvdacID, collateral, borrower}},
		{cfg.Spoke, spokeWriteABI, "setUsingAsCollateral", []any{nvdacID, true, borrower}},
		{cfg.Spoke, spokeWriteABI, "borrow", []any{usdcID, probe, borrower}},
	}
	for _, s := range steps {
		if err := send(ctx, client, borrower, s.to, s.abi, s.name, s.args...); err != nil {
			return common.Address{}, err
		}
	}
	// HF x debt is fixed for a given collateral, so the 10 USDC probe sizes the rest of the debt.
	if hf, _, err = accountData(ctx, client, cfg, borrower); err != nil {
		return common.Address{}, err
	}
	rest := new(big.Int).Mul(hf, probe)
	rest.Div(rest, targetHF).Sub(rest, probe)
	if err := send(ctx, client, borrower, cfg.Spoke, spokeWriteABI, "borrow", usdcID, rest, borrower); err != nil {
		return common.Address{}, err
	}
	return borrower, nil
}

// StageWallet gives the account stand-in NVDAc in its wallet and gas money, with no loan and no deposit: the
// start of a new borrower. The hub is minted the stand-in too, because it checks its token balance against its
// own books. Stock is the amount in token units. Anvil only, like StageLoan.
func StageWallet(ctx context.Context, client *rpc.Client, root string, cfg config.Config, account common.Address, stock *big.Int) error {
	if cfg.Mode != config.ModeFork {
		return errors.New("staging runs only in fork mode")
	}
	if err := RequireAnvil(ctx, client); err != nil {
		return err
	}
	code, err := standInCode(root)
	if err != nil {
		return err
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", nvdac, hexutil.Bytes(code)); err != nil {
		return fmt.Errorf("set stand-in token code: %w", rpcerr.Safe(err))
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", account, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return fmt.Errorf("fund account gas: %w", rpcerr.Safe(err))
	}
	if err := client.CallContext(ctx, nil, "anvil_impersonateAccount", account); err != nil {
		return fmt.Errorf("impersonate account: %w", rpcerr.Safe(err))
	}
	for _, m := range []struct {
		to     common.Address
		amount *big.Int
	}{{hub, big.NewInt(1e18)}, {account, stock}} {
		if err := send(ctx, client, account, nvdac, tokenABI, "mint", m.to, m.amount); err != nil {
			return err
		}
	}
	return nil
}

func send(ctx context.Context, client *rpc.Client, from, to common.Address, a abi.ABI, method string, args ...any) error {
	data, err := a.Pack(method, args...)
	if err != nil {
		return err
	}
	if _, err := Send(ctx, client, from, to, data); err != nil {
		return fmt.Errorf("%s: %w", method, err)
	}
	return nil
}

func accountData(ctx context.Context, client *rpc.Client, cfg config.Config, user common.Address) (hf, borrows *big.Int, err error) {
	data, err := loan.ReadAccountData(ctx, ethclient.NewClient(client), cfg.Spoke, user)
	if err != nil {
		return nil, nil, err
	}
	return data.HealthFactor, data.BorrowCount, nil
}

func standInCode(root string) ([]byte, error) {
	path := filepath.Join(root, "out", "StandInStockToken.sol", "StandInStockToken.json")
	b, err := os.ReadFile(path)
	if err != nil {
		return nil, fmt.Errorf("stand-in token build output (run forge build): %w", err)
	}
	var artifact struct {
		DeployedBytecode struct {
			Object string `json:"object"`
		} `json:"deployedBytecode"`
	}
	if err := json.Unmarshal(b, &artifact); err != nil {
		return nil, err
	}
	return hexutil.Decode(artifact.DeployedBytecode.Object)
}

func mustABI(s string) abi.ABI {
	a, err := abi.JSON(strings.NewReader(s))
	if err != nil {
		panic(err)
	}
	return a
}
