package server_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type receiptReader struct {
	fakeReader
	receipts []loan.Receipt
	estimate loan.EstimateView
	// seen records the arguments of the last ReadEstimate call; reads counts the calls.
	seen  *estimateCall
	reads *int
}

type estimateCall struct {
	reserve   int
	allowance *big.Int
}

func (r receiptReader) Read(context.Context, common.Address) (loan.View, error) {
	return loan.View{HasLoan: true, HealthFactor: big.NewInt(1e18), Receipts: r.receipts}, nil
}

func (r receiptReader) ReadEstimate(_ context.Context, _ common.Address, reserve int, _, _, allowance *big.Int) (loan.EstimateView, error) {
	if r.reads != nil {
		*r.reads++
	}
	if r.seen != nil {
		*r.seen = estimateCall{reserve, allowance}
	}
	return r.estimate, nil
}

// The loan route carries every field of the receipt (spec 4.4). Each field has its own value, so a swap shows.
func TestLoanRoute_receiptCarriesEveryField_withDistinctValues(t *testing.T) {
	n := func(v int64) *big.Int { return big.NewInt(v) }
	rc := loan.Receipt{
		TxHash: common.HexToHash("0xabc"), BlockNumber: 777, Caller: common.HexToAddress("0xca11"), HealthFactor: big.NewInt(1.2345e18),
		Borrower: common.HexToAddress("0xb0b"), StockReserveID: 5, StockSymbol: "NVDAc", StockDecimals: 8,
		Repay: n(1001), StockWithdrawn: n(1002), StockSold: n(1003), StockResupplied: n(1004), UsdcReceived: n(1005),
		OraclePrice: n(1006), TwapPrice: n(1007), FloorPrice: n(1008), Fee: n(1009), Tip: n(1010), HealthFactorBefore: big.NewInt(1.0987e18),
	}
	code, body := get(t, server.New(deployedCfg(), receiptReader{receipts: []loan.Receipt{rc}}), "/api/loan/0x00000000000000000000000000000000000b0b02")
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var out struct {
		Receipts []map[string]any `json:"receipts"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || len(out.Receipts) != 1 {
		t.Fatalf("decode %q: %v", body, err)
	}
	got := out.Receipts[0]
	want := map[string]any{
		"repay": "1001", "stockWithdrawn": "1002", "stockSold": "1003", "stockResupplied": "1004", "usdcReceived": "1005",
		"oraclePrice": "1006", "twapPrice": "1007", "floorPrice": "1008", "fee": "1009", "tip": "1010",
		"healthFactor": "1.23", "healthFactorBefore": "1.09", "stockSymbol": "NVDAc", "stockDecimals": float64(8),
		"stockReserveId": float64(5), "blockNumber": float64(777),
	}
	for k, v := range want {
		if got[k] != v {
			t.Errorf("%s = %v, want %v", k, got[k], v)
		}
	}
	if got["caller"] != rc.Caller.Hex() || got["borrower"] != rc.Borrower.Hex() || got["txHash"] != rc.TxHash.Hex() {
		t.Errorf("caller %v borrower %v tx %v", got["caller"], got["borrower"], got["txHash"])
	}
}

// The estimate route rounds the stock the sale takes up and the health factor down, and says why when there is none.
func TestEstimateRoute_figuresAreRoundedTheSafeWay_andAReasonHasNoFigures(t *testing.T) {
	est := loan.EstimateView{
		Estimate: health.Estimate{
			PriceAtTrigger: big.NewRat(150, 1), RepayUSD: big.NewRat(43964, 100), StockSold: big.NewRat(29954, 10000),
			HealthFactorAfter: big.NewRat(1499, 1000), Capped: true,
		},
		StockSymbol: "NVDAc", StockDecimals: 2,
	}
	_, body := get(t, server.New(deployedCfg(), receiptReader{estimate: est}), "/api/estimate/0x00000000000000000000000000000000000b0b02?reserve=5&trigger=1150000000000000000&target=1250000000000000000")
	var out map[string]any
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if out["stockSold"] != "3.00" || out["healthFactorAfter"] != "1.49" || out["repayUsdc"] != "439.64" || out["priceAtTrigger"] != "150.00" || out["capped"] != true {
		t.Errorf("figures %v", out)
	}
	none := loan.EstimateView{Estimate: health.Estimate{Reason: "this address has no loan"}, StockSymbol: "NVDAc"}
	_, body = get(t, server.New(deployedCfg(), receiptReader{estimate: none}), "/api/estimate/0x00000000000000000000000000000000000b0b02?reserve=5&trigger=1150000000000000000&target=1250000000000000000")
	out = map[string]any{}
	_ = json.Unmarshal([]byte(body), &out)
	if out["reason"] != "this address has no loan" || out["repayUsdc"] != nil {
		t.Errorf("no-estimate answer %v", out)
	}
	code, _ := get(t, server.New(deployedCfg(), receiptReader{}), "/api/estimate/0x00000000000000000000000000000000000b0b02?reserve=5&trigger=1250000000000000000&target=1150000000000000000")
	if code != http.StatusBadRequest {
		t.Errorf("target under trigger: status %d, want 400", code)
	}
}

const estimatePath = "/api/estimate/0x00000000000000000000000000000000000b0b02?trigger=1150000000000000000&target=1250000000000000000"

// The typed allowance goes to the reader, and the answer can differ with it; an absent allowance is no cap.
func TestEstimateRoute_passesTheAllowanceToTheReader(t *testing.T) {
	var seen estimateCall
	h := server.New(deployedCfg(), receiptReader{seen: &seen})
	if code, _ := get(t, h, estimatePath+"&reserve=5&allowance=1000000"); code != http.StatusOK || seen.allowance == nil || seen.allowance.Int64() != 1_000_000 || seen.reserve != 5 {
		t.Errorf("code %d seen %+v, want reserve 5 and allowance 1000000", code, seen)
	}
	seen = estimateCall{}
	get(t, h, estimatePath+"&reserve=5")
	if seen.allowance != nil {
		t.Errorf("allowance %v without the query key, want none", seen.allowance)
	}
}

// An unknown reserve, USDC, or a bad allowance is a bad request before any chain read.
func TestEstimateRoute_badReserveOrAllowance_is400WithNoChainRead(t *testing.T) {
	reads := 0
	h := server.New(deployedCfg(), receiptReader{reads: &reads})
	for _, q := range []string{"&reserve=99", "&reserve=7", "&reserve=-1", "&reserve=x", "&reserve=5&allowance=abc", "&reserve=5&allowance=0", "&reserve=5&allowance=-4"} {
		if code, body := get(t, h, estimatePath+q); code != http.StatusBadRequest {
			t.Errorf("%s: status %d (%s), want 400", q, code, body)
		}
	}
	if reads != 0 {
		t.Errorf("%d chain reads for bad requests, want 0", reads)
	}
}

// A protect that repays the whole loan has no health factor after: the answer says so and has no figure for it.
func TestEstimateRoute_wholeLoan_saysSoAndHasNoHealthFactorAfter(t *testing.T) {
	est := loan.EstimateView{
		Estimate:    health.Estimate{PriceAtTrigger: big.NewRat(150, 1), RepayUSD: big.NewRat(115, 100), StockSold: big.NewRat(29954, 10000), WholeLoan: true},
		StockSymbol: "NVDAc", StockDecimals: 2,
	}
	_, body := get(t, server.New(deployedCfg(), receiptReader{estimate: est}), "/api/estimate/0x00000000000000000000000000000000000b0b02?reserve=5&trigger=1150000000000000000&target=1250000000000000000")
	var out map[string]any
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if out["wholeLoan"] != true || out["stockSold"] != "3.00" || out["repayUsdc"] != "1.15" {
		t.Errorf("answer %v", out)
	}
	if _, has := out["healthFactorAfter"]; has {
		t.Errorf("a whole-loan answer has no healthFactorAfter: %v", out)
	}
}
