package loan_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// A node that answers the receipt log query with one log of the real guard's Receipt event. Every field has its own
// value, so a swap of two fields shows.
func TestRead_receiptsComeFromTheGuardsReceiptEvent_withDistinctFields(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	event, ok := cfg.GuardABI.Events["Receipt"]
	if !ok {
		t.Fatal("the guard ABI has no Receipt event")
	}
	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	caller := common.HexToAddress("0x00000000000000000000000000000000000ca11e")
	stock := big.NewInt(5)
	// Non-indexed fields in the event's order: repay, stockWithdrawn, stockSold, stockResupplied, usdcReceived,
	// oraclePrice, twapPrice, floorPrice, fee, tip, healthFactorBefore, healthFactorAfter.
	nonIndexed := make([]any, 0, 12)
	for i := 0; i < 10; i++ {
		nonIndexed = append(nonIndexed, big.NewInt(int64(1000+i)))
	}
	hfBefore, hfAfter := big.NewInt(1.105e18), big.NewInt(1.2345e18)
	nonIndexed = append(nonIndexed, hfBefore, hfAfter)
	data, err := event.Inputs.NonIndexed().Pack(nonIndexed...)
	if err != nil {
		t.Fatal(err)
	}
	head := cfg.DeployBlock + 7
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
			if !addressIs(filter["address"], cfg.Guard) {
				t.Errorf("logs asked from %v, want the configured guard %s", filter["address"], cfg.Guard)
			}
			topics, _ := json.Marshal([]string{event.ID.Hex(), common.BytesToHash(borrower.Bytes()).Hex(), common.BigToHash(stock).Hex(), common.BytesToHash(caller.Bytes()).Hex()})
			result = `[{"address":"` + cfg.Guard.Hex() + `","topics":` + string(topics) + `,"data":"0x` + common.Bytes2Hex(data) +
				`","blockNumber":"0x` + new(big.Int).SetUint64(cfg.DeployBlock+3).Text(16) + `","transactionHash":"0x` + hex64("ab") +
				`","transactionIndex":"0x0","blockHash":"0x` + hex64("cd") + `","logIndex":"0x0","removed":false}]`
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	receipts, err := loan.NewReader(client, cfg).Receipts(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	if len(receipts) != 1 {
		t.Fatalf("%d receipts, want 1 (one log answered per range)", len(receipts))
	}
	got := receipts[0]
	if got.Caller != caller {
		t.Errorf("caller %s, want the third indexed field %s", got.Caller, caller)
	}
	if got.HealthFactor.Cmp(hfAfter) != 0 {
		t.Errorf("health factor %s, want the health factor after %s (not the one before %s)", got.HealthFactor, hfAfter, hfBefore)
	}
	if got.BlockNumber != cfg.DeployBlock+3 || got.TxHash != common.HexToHash("0x"+hex64("ab")) {
		t.Errorf("block %d tx %s", got.BlockNumber, got.TxHash)
	}
	// Every field of the receipt (spec 4.4), each with its own value: nonIndexed[i] is 1000+i for the ten amounts.
	if got.Borrower != borrower || got.StockReserveID != 5 {
		t.Errorf("borrower %s stock %d, want %s and 5", got.Borrower, got.StockReserveID, borrower)
	}
	for name, pair := range map[string][2]*big.Int{
		"repay": {got.Repay, big.NewInt(1000)}, "stockWithdrawn": {got.StockWithdrawn, big.NewInt(1001)},
		"stockSold": {got.StockSold, big.NewInt(1002)}, "stockResupplied": {got.StockResupplied, big.NewInt(1003)},
		"usdcReceived": {got.UsdcReceived, big.NewInt(1004)}, "oraclePrice": {got.OraclePrice, big.NewInt(1005)},
		"twapPrice": {got.TwapPrice, big.NewInt(1006)}, "floorPrice": {got.FloorPrice, big.NewInt(1007)},
		"fee": {got.Fee, big.NewInt(1008)}, "tip": {got.Tip, big.NewInt(1009)}, "healthFactorBefore": {got.HealthFactorBefore, hfBefore},
	} {
		if pair[0] == nil || pair[0].Cmp(pair[1]) != 0 {
			t.Errorf("%s = %v, want %s", name, pair[0], pair[1])
		}
	}
}

// R55: receipts are read in bounded block ranges. The node answers every log query with no logs and records the
// ranges. Head is 2.5 ranges past the deploy block: the queries are contiguous, none is wider than the bound, none
// starts before the deploy block, and the last one ends at the head.
func TestReceipts_areReadInBoundedRanges_fromTheDeployBlockToTheHead(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	head := cfg.DeployBlock + 25_000
	var spans [][2]uint64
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
			from, _ := new(big.Int).SetString(filter["fromBlock"].(string)[2:], 16)
			to, _ := new(big.Int).SetString(filter["toBlock"].(string)[2:], 16)
			spans = append(spans, [2]uint64{from.Uint64(), to.Uint64()})
			result = `[]`
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	if _, err := loan.NewReader(client, cfg).Receipts(context.Background(), common.HexToAddress("0xb0b")); err != nil {
		t.Fatal(err)
	}
	if len(spans) < 3 {
		t.Fatalf("%d log queries for %d blocks, want at least 3", len(spans), head-cfg.DeployBlock)
	}
	next := cfg.DeployBlock
	for i, s := range spans {
		if s[0] != next {
			t.Errorf("query %d starts at %d, want %d (contiguous from the deploy block)", i, s[0], next)
		}
		if s[1]-s[0]+1 > loan.ReceiptBlockRange {
			t.Errorf("query %d spans %d blocks, bound is %d", i, s[1]-s[0]+1, loan.ReceiptBlockRange)
		}
		next = s[1] + 1
	}
	if next != head+1 {
		t.Errorf("the queries end at %d, want the head %d", next-1, head)
	}
}

func hex64(pair string) string {
	out := ""
	for i := 0; i < 32; i++ {
		out += pair
	}
	return out
}

// addressIs says whether the filter's address field (one address or a list of one) is want.
func addressIs(v any, want common.Address) bool {
	if list, ok := v.([]any); ok && len(list) == 1 {
		v = list[0]
	}
	s, _ := v.(string)
	return common.IsHexAddress(s) && common.HexToAddress(s) == want
}
