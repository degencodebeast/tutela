package fork

import (
	"context"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/rpcerr"
)

// governanceStandIn is the runtime code of a contract that answers every call with (true, 0): "allowed, no delay". It stands in
// for the spoke's access manager while the config setter runs, as the Foundry fork tests do with a mocked canCall. Fork only.
var governanceStandIn = hexutil.MustDecode("0x600160005260406000f3")

// freezerAccount sends the setter call. Any address works once the access manager allows every caller.
var freezerAccount = common.HexToAddress("0x00000000000000000000000000000000f2ee2e00")

var freezeABI = mustABI(`[
 {"type":"function","name":"authority","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"getReserveConfig","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"tuple","components":[
  {"name":"collateralRisk","type":"uint24"},{"name":"paused","type":"bool"},{"name":"frozen","type":"bool"},{"name":"borrowable","type":"bool"},{"name":"receiveSharesEnabled","type":"bool"}]}]},
 {"type":"function","name":"updateReserveConfig","stateMutability":"nonpayable","inputs":[{"name":"reserveId","type":"uint256"},{"name":"config","type":"tuple","components":[
  {"name":"collateralRisk","type":"uint24"},{"name":"paused","type":"bool"},{"name":"frozen","type":"bool"},{"name":"borrowable","type":"bool"},{"name":"receiveSharesEnabled","type":"bool"}]}],"outputs":[]}]`)

type reserveConfig struct {
	CollateralRisk       *big.Int
	Paused               bool
	Frozen               bool
	Borrowable           bool
	ReceiveSharesEnabled bool
}

func readReserveConfig(ctx context.Context, client *rpc.Client, spoke common.Address, id *big.Int) (reserveConfig, error) {
	var c reserveConfig
	data, err := freezeABI.Pack("getReserveConfig", id)
	if err != nil {
		return c, err
	}
	var out hexutil.Bytes
	if err := client.CallContext(ctx, &out, "eth_call", map[string]any{"to": spoke, "data": hexutil.Bytes(data)}, "latest"); err != nil {
		return c, fmt.Errorf("read reserve config: %w", rpcerr.Safe(err))
	}
	vals, err := freezeABI.Unpack("getReserveConfig", out)
	if err != nil || len(vals) != 1 {
		return c, errors.New("cannot read the reserve config")
	}
	return *abi.ConvertType(vals[0], new(reserveConfig)).(*reserveConfig), nil
}

// FreezeReserve sets the frozen flag of one reserve through the spoke's own config setter, as governance would, with the
// other fields kept. The access manager gets a stand-in code only for the length of the call; its own code is put back on
// every path. Aave then refuses a new supply of that reserve. Fork only: the same checks as ArmGuard.
func FreezeReserve(ctx context.Context, client *rpc.Client, cfg config.Config, reserveID *big.Int) error {
	if err := requireAnvilNode(ctx, client, cfg); err != nil {
		return err
	}
	data, err := freezeABI.Pack("authority")
	if err != nil {
		return err
	}
	var raw hexutil.Bytes
	if err := client.CallContext(ctx, &raw, "eth_call", map[string]any{"to": cfg.Spoke, "data": hexutil.Bytes(data)}, "latest"); err != nil || len(raw) != 32 {
		return errors.New("cannot read the spoke's access manager")
	}
	authority := common.BytesToAddress(raw)
	var original hexutil.Bytes
	if err := client.CallContext(ctx, &original, "eth_getCode", authority, "latest"); err != nil {
		return fmt.Errorf("read access manager code: %w", rpcerr.Safe(err))
	}
	before, err := readReserveConfig(ctx, client, cfg.Spoke, reserveID)
	if err != nil {
		return err
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", authority, hexutil.Bytes(governanceStandIn)); err != nil {
		return fmt.Errorf("set stand-in code: %w", rpcerr.Safe(err))
	}
	sendErr := func() error {
		if err := client.CallContext(ctx, nil, "anvil_impersonateAccount", freezerAccount); err != nil {
			return fmt.Errorf("impersonate: %w", rpcerr.Safe(err))
		}
		if err := client.CallContext(ctx, nil, "anvil_setBalance", freezerAccount, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
			return fmt.Errorf("fund: %w", rpcerr.Safe(err))
		}
		before.Frozen = true
		return send(ctx, client, freezerAccount, cfg.Spoke, freezeABI, "updateReserveConfig", reserveID, before)
	}()
	restoreErr := client.CallContext(ctx, nil, "anvil_setCode", authority, original)
	if sendErr != nil {
		return sendErr
	}
	if restoreErr != nil {
		return fmt.Errorf("put the access manager code back: %w", rpcerr.Safe(restoreErr))
	}
	after, err := readReserveConfig(ctx, client, cfg.Spoke, reserveID)
	if err != nil {
		return err
	}
	if !after.Frozen || after.Paused {
		return errors.New("the reserve is not frozen after the setter call")
	}
	return nil
}
