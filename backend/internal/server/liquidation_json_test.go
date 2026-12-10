package server_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type liquidationReader struct {
	fakeReader
	liquidation *loan.Liquidation
}

func (r liquidationReader) Read(context.Context, common.Address) (loan.View, error) {
	return loan.View{HasCollateral: true, Liquidation: r.liquidation}, nil
}

// The loan route carries the liquidation with each field its own value, so a swap between debt and stock shows.
func TestLoanRoute_liquidationCarriesItsFields_withDistinctValues(t *testing.T) {
	l := &loan.Liquidation{
		TxHash: common.HexToHash("0xdef"), BlockNumber: 888, Liquidator: common.HexToAddress("0xdd1"),
		CollateralReserveID: 5, DebtReserveID: 7, StockSymbol: "NVDAc", StockDecimals: 8,
		DebtRepaid: big.NewInt(807_230_000), CollateralSeized: big.NewInt(784_500_000), RestoredPremiumRay: mustBig("1230000000000000000000000"),
	}
	code, body := get(t, server.New(deployedCfg(), liquidationReader{liquidation: l}), "/api/loan/0x00000000000000000000000000000000000b0b02")
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var out struct {
		Liquidation map[string]any `json:"liquidation"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || out.Liquidation == nil {
		t.Fatalf("decode %q: %v", body, err)
	}
	want := map[string]any{
		"txHash": l.TxHash.Hex(), "blockNumber": float64(888), "liquidator": l.Liquidator.Hex(), "stockSymbol": "NVDAc",
		"stockDecimals": float64(8), "debtRepaid": "807230000", "collateralSeized": "784500000",
		"restoredPremiumRay": "1230000000000000000000000",
	}
	for k, v := range want {
		if out.Liquidation[k] != v {
			t.Errorf("%s = %v, want %v", k, out.Liquidation[k], v)
		}
	}
}

func TestLoanRoute_noLiquidation_isNull(t *testing.T) {
	_, body := get(t, server.New(deployedCfg(), liquidationReader{}), "/api/loan/0x00000000000000000000000000000000000b0b02")
	var out map[string]json.RawMessage
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if string(out["liquidation"]) != "null" {
		t.Fatalf("liquidation = %s, want null", out["liquidation"])
	}
}

func mustBig(s string) *big.Int {
	v, ok := new(big.Int).SetString(s, 10)
	if !ok {
		panic("bad number " + s)
	}
	return v
}
