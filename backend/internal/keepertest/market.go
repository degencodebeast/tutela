package keepertest

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"path/filepath"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
)

const marketABIJSON = `[
 {"type":"function","name":"ORACLE","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"getReserveSource","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"getReservePrice","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"latestRoundData","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint80"},{"name":"","type":"int256"},{"name":"","type":"uint256"},{"name":"","type":"uint256"},{"name":"","type":"uint80"}]},
 {"type":"function","name":"set","inputs":[{"name":"roundId","type":"uint80"},{"name":"answer","type":"int256"},{"name":"updatedAt","type":"uint256"}],"outputs":[]},
 {"type":"function","name":"moveTo","inputs":[{"name":"pool","type":"address"},{"name":"sqrtPriceX96","type":"uint160"}],"outputs":[]},
 {"type":"function","name":"pool","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"slot0","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint160"},{"name":"","type":"int24"},{"name":"","type":"uint16"},{"name":"","type":"uint16"},{"name":"","type":"uint16"},{"name":"","type":"bool"}]}]`

var marketABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(marketABIJSON))
	if err != nil {
		panic(err)
	}
	return a
}()

// moverAddress is where the test-only pool mover is put on the fork: an address with no history.
var moverAddress = common.HexToAddress("0x0000000000000000000000000000000000c0ffee")

// Market scripts price paths for one stock on the fork: the Aave oracle through an etched feed and the stock's
// Aerodrome pool through the test-only pool mover (the contracts in contracts/test, built by forge build). Anvil only.
type Market struct {
	Client *rpc.Client
	Cfg    config.Config
	Root   string
	Stock  int
	feed   common.Address
	pool   common.Address
	oracle common.Address
	round  *big.Int
}

// NewMarket etches the stock's feed (keeping its current price, update time now) and the pool mover.
func NewMarket(ctx context.Context, client *rpc.Client, cfg config.Config, root string, stock int) (*Market, error) {
	if err := fork.RequireAnvil(ctx, client); err != nil {
		return nil, err
	}
	if err := fork.InstallStandIn(ctx, client, root, cfg); err != nil {
		return nil, err
	}
	m := &Market{Client: client, Cfg: cfg, Root: root, Stock: stock}
	oracle, err := m.callAddr(ctx, cfg.Spoke, "ORACLE")
	if err != nil {
		return nil, err
	}
	m.oracle = oracle
	if m.feed, err = m.callAddr(ctx, oracle, "getReserveSource", big.NewInt(int64(stock))); err != nil {
		return nil, err
	}
	if m.pool, err = m.callAddr(ctx, cfg.Guard, "pool", big.NewInt(int64(stock))); err != nil {
		return nil, err
	}
	out, err := m.call(ctx, m.feed, "latestRoundData")
	if err != nil {
		return nil, err
	}
	m.round = out[0].(*big.Int)
	answer := out[1].(*big.Int)
	feedCode, err := artifactCode(root, "EtchedFeed")
	if err != nil {
		return nil, err
	}
	moverCode, err := artifactCode(root, "PoolMover")
	if err != nil {
		return nil, err
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", m.feed, hexutil.Bytes(feedCode)); err != nil {
		return nil, errors.New("etch feed failed")
	}
	if err := client.CallContext(ctx, nil, "anvil_setCode", moverAddress, hexutil.Bytes(moverCode)); err != nil {
		return nil, errors.New("etch mover failed")
	}
	return m, m.SetOracle(ctx, answer, 0)
}

func artifactCode(root, name string) ([]byte, error) {
	b, err := os.ReadFile(filepath.Join(root, "out", name+".sol", name+".json"))
	if err != nil {
		return nil, fmt.Errorf("%s build output (run forge build): %w", name, err)
	}
	var a struct {
		DeployedBytecode struct {
			Object string `json:"object"`
		} `json:"deployedBytecode"`
	}
	if err := json.Unmarshal(b, &a); err != nil {
		return nil, err
	}
	return hexutil.Decode(a.DeployedBytecode.Object)
}

func (m *Market) call(ctx context.Context, to common.Address, method string, args ...any) ([]any, error) {
	input, err := marketABI.Pack(method, args...)
	if err != nil {
		return nil, err
	}
	out, err := ethclient.NewClient(m.Client).CallContract(ctx, ethereum.CallMsg{To: &to, Data: input}, nil)
	if err != nil {
		return nil, fmt.Errorf("%s: read failed", method)
	}
	return marketABI.Unpack(method, out)
}

func (m *Market) callAddr(ctx context.Context, to common.Address, method string, args ...any) (common.Address, error) {
	out, err := m.call(ctx, to, method, args...)
	if err != nil {
		return common.Address{}, err
	}
	return out[0].(common.Address), nil
}

// send makes a transaction from an impersonated account that anyone could make (the etched feed and the mover take any caller).
func (m *Market) send(ctx context.Context, to common.Address, method string, args ...any) error {
	data, err := marketABI.Pack(method, args...)
	if err != nil {
		return err
	}
	who := common.HexToAddress("0x0000000000000000000000000000000000f00d01")
	if err := m.Client.CallContext(ctx, nil, "anvil_setBalance", who, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return errors.New("fund scripter failed")
	}
	if err := m.Client.CallContext(ctx, nil, "anvil_impersonateAccount", who); err != nil {
		return errors.New("impersonate scripter failed")
	}
	_, err = fork.Send(ctx, m.Client, who, to, data)
	return err
}

// OraclePrice is the Aave oracle's price of the stock now (8 decimals).
func (m *Market) OraclePrice(ctx context.Context) (*big.Int, error) {
	out, err := m.call(ctx, m.oracle, "getReservePrice", big.NewInt(int64(m.Stock)))
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

// OraclePriceOf is the Aave oracle's price of any reserve now (8 decimals).
func (m *Market) OraclePriceOf(ctx context.Context, reserve int) (*big.Int, error) {
	out, err := m.call(ctx, m.oracle, "getReservePrice", big.NewInt(int64(reserve)))
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

// SetOracle makes the feed report answer (8 decimals) with the update time now minus age seconds.
func (m *Market) SetOracle(ctx context.Context, answer *big.Int, age uint64) error {
	var h struct {
		Time hexutil.Uint64 `json:"timestamp"`
	}
	if err := m.Client.CallContext(ctx, &h, "eth_getBlockByNumber", "latest", false); err != nil {
		return errors.New("read head failed")
	}
	m.round = new(big.Int).Add(m.round, big.NewInt(1))
	return m.send(ctx, m.feed, "set", m.round, answer, new(big.Int).SetUint64(uint64(h.Time)-age))
}

// SetOracleKeepPrice keeps the price and makes the feed's last update age seconds old.
func (m *Market) SetOracleKeepPrice(ctx context.Context, age uint64) error {
	p, err := m.OraclePrice(ctx)
	if err != nil {
		return err
	}
	return m.SetOracle(ctx, p, age)
}

// PoolPrice is the pool's spot price in USDC per whole stock with 18 decimals.
func (m *Market) PoolPrice(ctx context.Context) (*big.Int, error) {
	out, err := m.call(ctx, m.pool, "slot0")
	if err != nil {
		return nil, err
	}
	sqrt := out[0].(*big.Int)
	// price = 1e20 * 2^192 / sqrt^2 (USDC per whole stock, 18 decimals), as the guard's own tests compute it.
	num := new(big.Int).Lsh(big.NewInt(1), 192)
	num.Mul(num, big.NewInt(1)).Mul(num, new(big.Int).Exp(big.NewInt(10), big.NewInt(20), nil))
	return num.Div(num, new(big.Int).Mul(sqrt, sqrt)), nil
}

// MovePool trades the pool to usdcPerStock (18 decimals): stock is sold into it to lower the price.
func (m *Market) MovePool(ctx context.Context, usdcPerStock *big.Int) error {
	num := new(big.Int).Lsh(big.NewInt(1), 192)
	num.Mul(num, new(big.Int).Exp(big.NewInt(10), big.NewInt(20), nil)).Div(num, usdcPerStock)
	return m.send(ctx, moverAddress, "moveTo", m.pool, new(big.Int).Sqrt(num))
}

// PoolAtOracle moves the pool to the oracle price (USDC per whole stock = stock price / USDC price).
func (m *Market) PoolAtOracle(ctx context.Context, usdcPrice *big.Int) error {
	p, err := m.OraclePrice(ctx)
	if err != nil {
		return err
	}
	return m.MovePool(ctx, new(big.Int).Div(new(big.Int).Mul(p, big.NewInt(1e18)), usdcPrice))
}

// Warp moves the chain clock forward by seconds and mines one block.
func (m *Market) Warp(ctx context.Context, seconds int64) error {
	if err := m.Client.CallContext(ctx, nil, "evm_increaseTime", seconds); err != nil {
		return errors.New("evm_increaseTime failed")
	}
	return m.Client.CallContext(ctx, nil, "evm_mine")
}
