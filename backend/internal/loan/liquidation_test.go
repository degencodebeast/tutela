package loan_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

const liquidationSig = "LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"

// liquidationData packs the event's non-indexed fields: liquidator, receiveShares, debtAmountRestored, drawnSharesLiquidated,
// the premium delta (three words), collateralAmountRemoved, collateralSharesLiquidated, collateralSharesToLiquidator.
func liquidationData(liquidator common.Address, debt, collateral int64) []byte {
	word := func(v *big.Int) []byte { return common.LeftPadBytes(v.Bytes(), 32) }
	var out []byte
	for _, v := range []*big.Int{
		new(big.Int).SetBytes(liquidator.Bytes()), big.NewInt(0), big.NewInt(debt), big.NewInt(7001), big.NewInt(7002), big.NewInt(7003), big.NewInt(7004),
		big.NewInt(collateral), big.NewInt(7005), big.NewInt(7006),
	} {
		out = append(out, word(v)...)
	}
	return out
}

func liquidationNode(t *testing.T, cfg config.Config, head uint64, logsFor func(from, to uint64) string, spans *[][2]uint64) *rpc.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params []any           `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `"0x"`
		switch req.Method {
		case "eth_blockNumber":
			result = `"0x` + new(big.Int).SetUint64(head).Text(16) + `"`
		case "eth_getLogs":
			filter := req.Params[0].(map[string]any)
			if !addressIs(filter["address"], cfg.Spoke) {
				t.Errorf("logs asked from %v, want the spoke %s", filter["address"], cfg.Spoke)
			}
			from, _ := new(big.Int).SetString(filter["fromBlock"].(string)[2:], 16)
			to, _ := new(big.Int).SetString(filter["toBlock"].(string)[2:], 16)
			if spans != nil {
				*spans = append(*spans, [2]uint64{from.Uint64(), to.Uint64()})
			}
			result = logsFor(from.Uint64(), to.Uint64())
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

// A liquidation found: every field has its own value, so a swap between debt and collateral, or between the two reserves, shows.
func TestLiquidations_foundWithDistinctFields(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	liquidator := common.HexToAddress("0x00000000000000000000000000000000000dd001")
	topic0 := crypto.Keccak256Hash([]byte(liquidationSig))
	topics, _ := json.Marshal([]string{topic0.Hex(), common.BigToHash(big.NewInt(5)).Hex(), common.BigToHash(big.NewInt(7)).Hex(), common.BytesToHash(borrower.Bytes()).Hex()})
	at := cfg.DeployBlock + 3
	client := liquidationNode(t, cfg, cfg.DeployBlock+7, func(from, to uint64) string {
		if at < from || at > to {
			return `[]`
		}
		return `[{"address":"` + cfg.Spoke.Hex() + `","topics":` + string(topics) + `,"data":"0x` + common.Bytes2Hex(liquidationData(liquidator, 807_230_000, 784_500_000)) +
			`","blockNumber":"0x` + new(big.Int).SetUint64(at).Text(16) + `","transactionHash":"0x` + hex64("ab") + `","transactionIndex":"0x0","blockHash":"0x` + hex64("cd") + `","logIndex":"0x0","removed":false}]`
	}, nil)
	got, err := loan.NewReader(client, cfg).Liquidations(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 {
		t.Fatalf("%d liquidations, want 1", len(got))
	}
	l := got[0]
	if l.TxHash != common.HexToHash("0x"+hex64("ab")) || l.BlockNumber != at || l.Liquidator != liquidator {
		t.Errorf("tx %s block %d liquidator %s", l.TxHash, l.BlockNumber, l.Liquidator)
	}
	if l.DebtRepaid.Int64() != 807_230_000 || l.CollateralSeized.Int64() != 784_500_000 {
		t.Errorf("debt %s collateral %s, want 807230000 and 784500000", l.DebtRepaid, l.CollateralSeized)
	}
	if l.RestoredPremiumRay == nil || l.RestoredPremiumRay.Int64() != 7004 {
		t.Errorf("restored premium %v, want 7004 (the event's third premium word)", l.RestoredPremiumRay)
	}
	if l.CollateralReserveID != 5 || l.DebtReserveID != 7 || l.StockSymbol == "" {
		t.Errorf("reserves %d and %d, symbol %q", l.CollateralReserveID, l.DebtReserveID, l.StockSymbol)
	}
}

func TestLiquidations_noneFound(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	client := liquidationNode(t, cfg, cfg.DeployBlock+7, func(uint64, uint64) string { return `[]` }, nil)
	got, err := loan.NewReader(client, cfg).Liquidations(context.Background(), common.HexToAddress("0xb0b"))
	if err != nil || len(got) != 0 {
		t.Fatalf("got %v, err %v; want none", got, err)
	}
}

// The reads are bounded: from the deploy block (a liquidation before it is never asked for), contiguous, none wider than the bound, the last ends at the head.
func TestLiquidations_areReadInBoundedRanges_fromTheDeployBlock(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	head := cfg.DeployBlock + 25_000
	var spans [][2]uint64
	client := liquidationNode(t, cfg, head, func(uint64, uint64) string { return `[]` }, &spans)
	if _, err := loan.NewReader(client, cfg).Liquidations(context.Background(), common.HexToAddress("0xb0b")); err != nil {
		t.Fatal(err)
	}
	next := cfg.DeployBlock
	for i, s := range spans {
		if s[0] != next || s[1]-s[0]+1 > loan.ReceiptBlockRange {
			t.Errorf("query %d is %d..%d, want it to start at %d and span at most %d", i, s[0], s[1], next, loan.ReceiptBlockRange)
		}
		next = s[1] + 1
	}
	if len(spans) < 3 || next != head+1 {
		t.Errorf("%d queries ending at %d, want at least 3 ending at the head %d", len(spans), next-1, head)
	}
}
