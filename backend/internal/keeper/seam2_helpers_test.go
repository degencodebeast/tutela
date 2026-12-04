package keeper_test

import (
	"context"
	"math/big"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
	"tutela/backend/internal/loan"
)

// nvdac is the reserve id of the stock the staged loans hold.
const nvdacReserve = 5

type env struct {
	ctx    context.Context
	client *rpc.Client
	eth    *ethclient.Client
	cfg    config.Config
	rig    *keepertest.Rig
	market *keepertest.Market
	usdc   *big.Int
	// gasLimit is the block gas limit at the start of the test, to put back after a hold.
	gasLimit uint64
	// The mining mode at the start: the fork runs interval mining with mixed mining, so automine reads false.
	startAutomine bool
	startInterval uint64
}

// setup connects to the fork (restored at the end of the test), puts the stock's pool at its oracle price and lets the
// 60 s TWAP and the fee settle there. Needs scripts/start-fork.sh and scripts/deploy-fork.sh first.
func setup(t *testing.T) *env {
	t.Helper()
	client, cfg := forktest.Setup(t)
	// Each scenario has its own deadline, so a stuck fork call fails that scenario in minutes and names the call.
	ctx, cancel := context.WithTimeout(context.Background(), 12*time.Minute)
	t.Cleanup(cancel)
	e := &env{ctx: ctx, client: client, eth: ethclient.NewClient(client), cfg: cfg}
	m, err := keepertest.NewMarket(ctx, client, cfg, forktest.RepoRoot(), nvdacReserve)
	if err != nil {
		t.Fatalf("market: %v", err)
	}
	e.market = m
	var head struct {
		GasLimit hexutil.Uint64 `json:"gasLimit"`
	}
	if err := client.CallContext(ctx, &head, "eth_getBlockByNumber", "latest", false); err != nil {
		t.Fatal(err)
	}
	e.gasLimit = uint64(head.GasLimit)
	// A scenario starts from the fork's normal mining and block gas limit; read them now, put them back at the end, and say so
	// at once if an earlier test left the block gas limit low.
	if e.gasLimit < 10_000_000 {
		t.Fatalf("the fork starts this test with a block gas limit of %d: an earlier test left it low", e.gasLimit)
	}
	var startAutomine bool
	if err := client.CallContext(ctx, &startAutomine, "anvil_getAutomine"); err != nil {
		t.Fatalf("anvil_getAutomine: %v", err)
	}
	// The fork is started with --block-time 1 (scripts/start-fork.sh): interval mining of 1 second is what to put back.
	e.startAutomine, e.startInterval = startAutomine, 1
	// Registered here, right after they are read, so it runs also when the test fails or times out, and before the snapshot
	// is reverted.
	t.Cleanup(e.restoreMining)
	e.assertMining(t)
	usdcOut, err := m.OraclePriceOf(ctx, loan.USDCReserve)
	if err != nil {
		t.Fatal(err)
	}
	e.usdc = usdcOut
	e.poolAtOracle(t)
	e.rig = keepertest.New(t, client, cfg)
	return e
}

func (e *env) poolAtOracle(t *testing.T) {
	t.Helper()
	if err := e.market.PoolAtOracle(e.ctx, e.usdc); err != nil {
		t.Fatalf("pool at oracle: %v", err)
	}
	if err := e.market.Warp(e.ctx, 150); err != nil {
		t.Fatal(err)
	}
}

// staged makes a loan at health factor hf with the guard armed (rule 1.15 / 1.25, allowance 10 NVDAc).
func (e *env) staged(t *testing.T, hf *big.Int) common.Address {
	t.Helper()
	b := forktest.FreshAddress(t)
	if _, err := fork.StageLoan(e.ctx, e.client, forktest.RepoRoot(), e.cfg, b, hf); err != nil {
		t.Fatalf("stage: %v", err)
	}
	if err := fork.ArmGuard(e.ctx, e.client, e.cfg, b, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	return b
}

func (e *env) hf(t *testing.T, b common.Address) *big.Int {
	t.Helper()
	d, err := loan.ReadAccountData(e.ctx, e.eth, e.cfg.Spoke, b)
	if err != nil {
		t.Fatal(err)
	}
	return d.HealthFactor
}

// fall moves the oracle and the pool down by bps basis points together, then lets 5 s pass.
func (e *env) fall(t *testing.T, bps int64) {
	t.Helper()
	p, err := e.market.OraclePrice(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	p.Mul(p, big.NewInt(10_000-bps)).Div(p, big.NewInt(10_000))
	if err := e.market.SetOracle(e.ctx, p, 0); err != nil {
		t.Fatal(err)
	}
	if err := e.market.MovePool(e.ctx, new(big.Int).Div(new(big.Int).Mul(p, big.NewInt(1e18)), e.usdc)); err != nil {
		t.Fatal(err)
	}
	if err := e.market.Warp(e.ctx, 5); err != nil {
		t.Fatal(err)
	}
}

func (e *env) tick(t *testing.T) {
	t.Helper()
	if err := e.rig.Keeper.Tick(e.ctx); err != nil {
		t.Fatalf("keeper tick: %v", err)
	}
}

func (e *env) nonce(t *testing.T) uint64 {
	t.Helper()
	n, err := e.eth.NonceAt(e.ctx, e.rig.Address, nil)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func (e *env) receipts(t *testing.T, b common.Address) []loan.Receipt {
	t.Helper()
	r, err := loan.NewReader(e.client, e.cfg).Receipts(e.ctx, b)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

// noKeyInLogs fails if the key file's content, with or without 0x, appears in the captured log.
func (e *env) noKeyInLogs(t *testing.T) {
	t.Helper()
	raw, err := os.ReadFile(e.rig.KeyFile)
	if err != nil {
		t.Fatal(err)
	}
	hexKey := strings.TrimPrefix(strings.TrimSpace(string(raw)), "0x")
	logs := e.rig.Logs.Text()
	if strings.Contains(strings.ToLower(logs), strings.ToLower(hexKey)) || strings.Contains(logs, hexKey[:32]) {
		t.Fatal("the key appears in the keeper log")
	}
}

var _ = keeper.KindWatching

// kc is a client of the fork with the keeper's own per-request deadline (keeper.DialClient).
func (e *env) kc(t *testing.T) *rpc.Client {
	t.Helper()
	c, err := keepertest.DialFork(e.ctx)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(c.Close)
	return c
}

// deterministicTime makes chain time depend on the test and not on the machine. Only the scenarios that need a time-exact price
// move call it (the price jump and the fee spike); the others run under the fork's own interval mining, as on mainnet. The fork mines an empty block every second
// (interval mining), so chain time runs with the wall clock, and a slow swap on a cold fork lets minutes of chain time pass:
// the 60 s TWAP and the fee catch up before the keeper looks, and the price scenarios see no wait. Here a transaction is mined
// at once (automine), no empty block is mined, and each block is exactly one second after the one before; time then moves only
// with a transaction, a mined block or Warp.
func (e *env) deterministicTime(t *testing.T) {
	t.Helper()
	for _, c := range []struct {
		method string
		args   []any
	}{{"evm_setIntervalMining", []any{0}}, {"evm_setAutomine", []any{true}}, {"anvil_setBlockTimestampInterval", []any{1}}} {
		if err := e.client.CallContext(e.ctx, nil, c.method, c.args...); err != nil {
			t.Fatalf("%s: %v", c.method, err)
		}
	}
	e.market.Exact = true
}

// resumeMining puts the block gas limit and the mining mode back (the fork's own: interval mining of 1 second) and keeps the
// pool as it is: a scenario that resumes mining wants its pending transaction mined.
func (e *env) resumeMining() {
	bg := context.Background()
	_ = e.client.CallContext(bg, nil, "evm_setBlockGasLimit", e.gasLimit)
	_ = e.client.CallContext(bg, nil, "evm_setAutomine", e.startAutomine)
	_ = e.client.CallContext(bg, nil, "anvil_removeBlockTimestampInterval")
	_ = e.client.CallContext(bg, nil, "evm_setIntervalMining", e.startInterval)
}

// restoreMining is resumeMining and also drops any transaction a failed test left in the pool. It runs at the end of a test.
func (e *env) restoreMining() {
	e.resumeMining()
	_ = e.client.CallContext(context.Background(), nil, "anvil_dropAllTransactions")
}

// assertMining sends a transaction that does nothing and fails the scenario at once if the fork does not mine it within 3 s: an
// earlier test left mining off.
func (e *env) assertMining(t *testing.T) {
	t.Helper()
	who := forktest.FreshAddress(t)
	if err := e.client.CallContext(e.ctx, nil, "anvil_setBalance", who, "0xde0b6b3a7640000"); err != nil {
		t.Fatal(err)
	}
	if err := e.client.CallContext(e.ctx, nil, "anvil_impersonateAccount", who); err != nil {
		t.Fatal(err)
	}
	var hash common.Hash
	if err := e.client.CallContext(e.ctx, &hash, "eth_sendTransaction", map[string]any{"from": who, "to": who, "value": "0x0", "gas": "0x5208"}); err != nil {
		t.Fatalf("probe transaction: %v", err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for time.Now().Before(deadline) {
		if r, err := e.eth.TransactionReceipt(e.ctx, hash); err == nil && r != nil {
			return
		}
		time.Sleep(100 * time.Millisecond)
	}
	t.Fatal("the fork did not mine a plain transaction within 3 s: an earlier test left mining off or the pool stuck")
}
