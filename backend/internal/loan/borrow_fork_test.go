package loan_test

import (
	"context"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

var (
	nvdac     = common.HexToAddress("0xb20000000000000000000078ee7ce2fE4908108C")
	writesABI = func() abi.ABI {
		a, err := abi.JSON(strings.NewReader(`[
 {"type":"function","name":"approve","inputs":[{"name":"spender","type":"address"},{"name":"amount","type":"uint256"}],"outputs":[{"type":"bool"}]},
 {"type":"function","name":"supply","inputs":[{"name":"reserveId","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"onBehalfOf","type":"address"}],"outputs":[{"type":"uint256"},{"type":"uint256"}]},
 {"type":"function","name":"borrow","inputs":[{"name":"reserveId","type":"uint256"},{"name":"amount","type":"uint256"},{"name":"onBehalfOf","type":"address"}],"outputs":[{"type":"uint256"},{"type":"uint256"}]},
 {"type":"function","name":"setUsingAsCollateral","inputs":[{"name":"reserveId","type":"uint256"},{"name":"usingAsCollateral","type":"bool"},{"name":"onBehalfOf","type":"address"}],"outputs":[]},
 {"type":"function","name":"getUserReserveStatus","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"},{"name":"user","type":"address"}],"outputs":[{"name":"usingAsCollateral","type":"bool"},{"name":"borrowing","type":"bool"}]}]`))
		if err != nil {
			panic(err)
		}
		return a
	}()
)

func mustPack(t *testing.T, method string, args ...any) []byte {
	t.Helper()
	data, err := writesABI.Pack(method, args...)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func callMsg(to common.Address, data []byte) ethereum.CallMsg {
	return ethereum.CallMsg{To: &to, Data: data}
}

// R36 on the fork: the health factor the page shows before a deposit and a borrow equals Aave's own figure after
// the real deposit and borrow. The page rounds down, so it may be lower than Aave's by at most the tolerance.
func TestReadBorrowAfter_matchesAavesHealthFactorAfterTheRealDepositAndBorrow(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	account := forktest.FreshAddress(t)
	if err := fork.StageWallet(ctx, client, forktest.RepoRoot(), cfg, account, big.NewInt(10e8)); err != nil {
		t.Fatal(err)
	}
	reader := loan.NewReader(client, cfg)
	deposit := &loan.Deposit{ReserveID: 5, Amount: big.NewInt(5e8)}
	borrow := big.NewInt(400e6)

	before, err := reader.ReadBorrowAfter(ctx, account, borrow, deposit)
	if err != nil {
		t.Fatal(err)
	}
	if before.HasLoan || before.Now != nil || before.After == nil {
		t.Fatalf("a new borrower has no loan and gets an after: %+v", before)
	}

	send := func(to common.Address, method string, args ...any) {
		t.Helper()
		data, err := writesABI.Pack(method, args...)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := fork.Send(ctx, client, account, to, data); err != nil {
			t.Fatalf("%s: %v", method, err)
		}
	}
	send(nvdac, "approve", cfg.Spoke, new(big.Int).Lsh(big.NewInt(1), 255))
	send(cfg.Spoke, "supply", big.NewInt(5), deposit.Amount, account)

	eth := ethclient.NewClient(client)
	out, err := eth.CallContract(ctx, callMsg(cfg.Spoke, mustPack(t, "getUserReserveStatus", big.NewInt(5), account)), nil)
	if err != nil {
		t.Fatal(err)
	}
	status, err := writesABI.Unpack("getUserReserveStatus", out)
	if err != nil {
		t.Fatal(err)
	}
	t.Logf("usingAsCollateral after supply, with no other call: %v", status[0])
	if !status[0].(bool) {
		send(cfg.Spoke, "setUsingAsCollateral", big.NewInt(5), true, account)
	}
	send(cfg.Spoke, "borrow", big.NewInt(7), borrow, account)

	data, err := loan.ReadAccountData(ctx, eth, cfg.Spoke, account)
	if err != nil {
		t.Fatal(err)
	}
	diff := new(big.Int).Sub(data.HealthFactor, before.After)
	t.Logf("shown after %s, Aave %s, diff %s", before.After, data.HealthFactor, diff)
	// Tolerance, named: 1e-6 of a health factor (1e12 in WAD), either side. The two figures differ by about 3e-9 on
	// the fork: interest accrues on the debt between the page's read and the borrow's block (about 1e-9 of the debt
	// per second at this rate), and Aave rounds share conversions. The page repeats the read right before each send.
	tolerance := big.NewInt(1e12)
	if new(big.Int).Abs(diff).Cmp(tolerance) > 0 {
		t.Errorf("Aave %s minus shown %s = %s, want within %s", data.HealthFactor, before.After, diff, tolerance)
	}
}

// The USDC borrow rate equals the Hub's own figure, read here with a separate call: the hub and asset id typed from
// the pinned block (hub 0xa4d5...864E, asset 7), no part of the reader's own lookup. The rate moves a little with
// each block (interest), and the fork mines a block every second, so a cold first read can span blocks. The reader reads at the
// head, so the test reads the head before and after the reader and reads the hub at the first head; the pair counts only when the
// head did not move in between (then the reader read at that same block). A pair that spans a block is read again.
func TestReadBorrowRate_equalsTheHubsDrawnRate(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	eth := ethclient.NewClient(client)
	hub := common.HexToAddress("0xa4d5947Eb727A052bae69C593FfC84247EC9864E")
	hubABI, err := abi.JSON(strings.NewReader(`[{"type":"function","name":"getAssetDrawnRate","stateMutability":"view","inputs":[{"name":"assetId","type":"uint256"}],"outputs":[{"name":"","type":"uint256"}]}]`))
	if err != nil {
		t.Fatal(err)
	}
	input, _ := hubABI.Pack("getAssetDrawnRate", big.NewInt(7))
	var got, want *big.Int
	for attempt := 0; ; attempt++ {
		if attempt == 10 {
			t.Fatal("the head moved during every one of 10 attempts")
		}
		first, err := eth.BlockNumber(ctx)
		if err != nil {
			t.Fatal(err)
		}
		got, err = loan.NewReader(client, cfg).ReadBorrowRate(ctx)
		if err != nil {
			t.Fatal(err)
		}
		out, err := eth.CallContract(ctx, callMsg(hub, input), new(big.Int).SetUint64(first))
		if err != nil {
			t.Fatal(err)
		}
		want = new(big.Int).SetBytes(out)
		last, err := eth.BlockNumber(ctx)
		if err != nil {
			t.Fatal(err)
		}
		if last == first {
			break
		}
	}
	if got.Cmp(want) != 0 {
		t.Errorf("rate %s, want %s", got, want)
	}
	// Sanity: a yearly rate between 0 and 100% in RAY.
	if got.Sign() <= 0 || got.Cmp(new(big.Int).Exp(big.NewInt(10), big.NewInt(27), nil)) >= 0 {
		t.Errorf("rate %s is not a yearly rate under 100%%", got)
	}
}

// The deposit list is every stock reserve and never USDC, each with the token the spoke names for it.
func TestReadStockReserves_listsTheStocksAndNotUSDC(t *testing.T) {
	client, cfg := forktest.Setup(t)
	got, err := loan.NewReader(client, cfg).ReadStockReserves(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 8 {
		t.Fatalf("got %d reserves, want 8 stocks", len(got))
	}
	for _, s := range got {
		if s.ReserveID == 7 {
			t.Errorf("USDC listed as a stock: %+v", s)
		}
		if s.ReserveID == 5 && (s.Symbol != "NVDAc" || s.Decimals != 8 || s.Underlying != nvdac) {
			t.Errorf("NVDAc row wrong: %+v", s)
		}
	}
}
