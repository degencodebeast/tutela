package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type fakeReader struct {
	view loan.HealthView
	err  error
}

func (f fakeReader) Read(context.Context, common.Address) (loan.View, error) {
	return loan.View{}, errors.New("not used")
}

func (f fakeReader) ReadHealth(context.Context, common.Address) (loan.HealthView, error) {
	return f.view, f.err
}

func (f fakeReader) ReadPageGuard(context.Context, common.Address) (loan.GuardView, error) {
	return loan.GuardView{}, errors.New("not used")
}

func (f fakeReader) ReadAfter(context.Context, common.Address, string, int, *big.Int) (loan.AfterView, error) {
	return loan.AfterView{}, errors.New("not used")
}

type healthJSON struct {
	Address         string  `json:"address"`
	Mode            string  `json:"mode"`
	Label           string  `json:"label"`
	HasLoan         bool    `json:"hasLoan"`
	HealthFactor    *string `json:"healthFactor"`
	HealthFactorWad *string `json:"healthFactorWad"`
	CollateralUsd   *string `json:"collateralUsd"`
	DebtUsdc        *string `json:"debtUsdc"`
	MarginPercent   *string `json:"marginPercent"`
	Stocks          []struct {
		Symbol                   string  `json:"symbol"`
		Amount                   string  `json:"amount"`
		PriceUsd                 string  `json:"priceUsd"`
		ValueUsd                 string  `json:"valueUsd"`
		LiquidationPriceUsd      *string `json:"liquidationPriceUsd"`
		DropPercent              *string `json:"dropPercent"`
		LiquidationReached       bool    `json:"liquidationReached"`
		NoSingleStockLiquidation bool    `json:"noSingleStockLiquidation"`
	} `json:"stocks"`
}

func testCfg() config.Config {
	return config.Config{Mode: config.ModeFork, ForkLabel: "Replay on a copy of Base"}
}

func stockIn(sym string, units, priceUSD int64, bps uint16) health.Collateral {
	return health.Collateral{Symbol: sym, Stock: true, Amount: big.NewInt(units), Decimals: 8, PriceE8: big.NewInt(priceUSD * 1e8), FactorBps: bps}
}

func healthView(hfWad string, collateral []health.Collateral, debtUnits int64) loan.HealthView {
	hf, _ := new(big.Int).SetString(hfWad, 10)
	debt := health.Debt{Units: big.NewInt(debtUnits), Decimals: 6, PriceE8: big.NewInt(1e8)}
	return loan.HealthView{HasLoan: true, HealthFactor: hf, Result: health.Compute(collateral, debt)}
}

func decodeHealth(t *testing.T, body string) healthJSON {
	t.Helper()
	var r healthJSON
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatalf("decode %q: %v", body, err)
	}
	return r
}

// R17: health factor, collateral, debt, each stock's liquidation price and percent drop, and the margin line.
func TestHealthRoute_returnsHealthLiquidationPriceDropAndMargin(t *testing.T) {
	// 10 NVDAc at $180, factor 70%; debt $1,050 -> HF 1.2.
	view := healthView("1200000000000000000", []health.Collateral{stockIn("NVDAc", 10e8, 180, 7000)}, 1_050_000_000)
	code, body := get(t, server.New(testCfg(), fakeReader{view: view}), "/api/health/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	r := decodeHealth(t, body)
	if !r.HasLoan || r.HealthFactor == nil || *r.HealthFactor != "1.20" || *r.HealthFactorWad != "1200000000000000000" {
		t.Fatalf("health factor wrong: %s", body)
	}
	if *r.CollateralUsd != "1800.00" || *r.DebtUsdc != "1050.00" || *r.MarginPercent != "16.6" {
		t.Errorf("collateral %s debt %s margin %s, want 1800.00, 1050.00, 16.6 (1 - 1/1.2 = 16.67, rounded down)", *r.CollateralUsd, *r.DebtUsdc, *r.MarginPercent)
	}
	if r.Mode != "fork" || r.Label != "Replay on a copy of Base" {
		t.Errorf("mode %q label %q", r.Mode, r.Label)
	}
	s := r.Stocks[0]
	if s.Symbol != "NVDAc" || s.Amount != "10.00000000" || s.PriceUsd != "180.00" || s.ValueUsd != "1800.00" ||
		*s.LiquidationPriceUsd != "150.00" || *s.DropPercent != "16.6" || s.NoSingleStockLiquidation || s.LiquidationReached {
		t.Errorf("stock line wrong: %+v", s)
	}
}

// R17: "no single-stock liquidation price" when one stock at zero still leaves the health factor above 1.
func TestHealthRoute_stockAtZeroLeavesHealthAboveOne_marksNoSingleStockLiquidationPrice(t *testing.T) {
	view := healthView("2000000000000000000", []health.Collateral{stockIn("NVDAc", 10e8, 180, 7000), stockIn("AAPLc", 4e8, 250, 7800)}, 700_000_000)
	_, body := get(t, server.New(testCfg(), fakeReader{view: view}), "/api/health/0x000000000000000000000000000000000000dEaD")
	for _, s := range decodeHealth(t, body).Stocks {
		if !s.NoSingleStockLiquidation || s.LiquidationPriceUsd != nil || s.DropPercent != nil {
			t.Errorf("%s: %+v, want the no-single-stock flag and no price", s.Symbol, s)
		}
	}
}

// X = 0 when the health factor is 1 or less; the liquidation price is already reached.
func TestHealthRoute_healthFactorBelowOne_marginZeroAndLiquidationReached(t *testing.T) {
	view := healthView("840000000000000000", []health.Collateral{stockIn("NVDAc", 10e8, 180, 7000)}, 1_500_000_000)
	_, body := get(t, server.New(testCfg(), fakeReader{view: view}), "/api/health/0x000000000000000000000000000000000000dEaD")
	r := decodeHealth(t, body)
	if *r.MarginPercent != "0.0" || !r.Stocks[0].LiquidationReached {
		t.Errorf("margin %s reached %v, want 0.0 and true", *r.MarginPercent, r.Stocks[0].LiquidationReached)
	}
}

func TestHealthRoute_noLoan(t *testing.T) {
	_, body := get(t, server.New(testCfg(), fakeReader{}), "/api/health/0x000000000000000000000000000000000000dEaD")
	r := decodeHealth(t, body)
	if r.HasLoan || r.HealthFactor != nil || len(r.Stocks) != 0 {
		t.Errorf("no-loan response wrong: %s", body)
	}
	if strings.Contains(body, `"hasCollateral":true`) {
		t.Errorf("an address with nothing on Aave has no collateral: %s", body)
	}
}

// A loan with a guard on: the answer carries the guard's own trigger and target; with none, both are null.
func TestHealthRoute_guardOn_carriesItsTriggerAndTarget(t *testing.T) {
	view := healthView("1540000000000000000", []health.Collateral{stockIn("NVDAc", 10e8, 180, 7000)}, 1_050_000_000)
	view.Rule = &loan.Rule{Trigger: big.NewInt(1_350_000_000_000_000_000), Target: big.NewInt(1_400_000_000_000_000_000), GuardedStock: 5, Active: true}
	_, body := get(t, server.New(testCfg(), fakeReader{view: view}), "/api/health/0x000000000000000000000000000000000000dEaD")
	if !strings.Contains(body, `"guardTriggerWad":"1350000000000000000"`) || !strings.Contains(body, `"guardTargetWad":"1400000000000000000"`) {
		t.Errorf("guard on: %s", body)
	}
	view.Rule = nil
	_, body = get(t, server.New(testCfg(), fakeReader{view: view}), "/api/health/0x000000000000000000000000000000000000dEaD")
	if !strings.Contains(body, `"guardTriggerWad":null`) || !strings.Contains(body, `"guardTargetWad":null`) {
		t.Errorf("no guard: %s", body)
	}
}

// Stock on Aave and no debt is not "no loan" for the page: the answer says the stock is there.
func TestHealthRoute_stockAndNoDebt_saysHasCollateral(t *testing.T) {
	_, body := get(t, server.New(testCfg(), fakeReader{view: loan.HealthView{HasCollateral: true}}), "/api/health/0x000000000000000000000000000000000000dEaD")
	r := decodeHealth(t, body)
	if r.HasLoan || r.HealthFactor != nil || !strings.Contains(body, `"hasCollateral":true`) {
		t.Errorf("stock-and-no-debt response wrong: %s", body)
	}
}

func TestHealthRoute_badAddress_is400(t *testing.T) {
	code, _ := get(t, server.New(testCfg(), fakeReader{}), "/api/health/nope")
	if code != http.StatusBadRequest {
		t.Errorf("status %d, want 400", code)
	}
}

// R34: a failed read shows a fixed message; the reader's error text, which could carry an RPC address, never reaches the body.
func TestHealthRoute_readFailure_bodyHasNoErrorText(t *testing.T) {
	reader := fakeReader{err: errors.New("dial https://provider.example/v2/SECRET-KEY-1 failed")}
	code, body := get(t, server.New(testCfg(), reader), "/api/health/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway || strings.Contains(body, "SECRET-KEY-1") || strings.Contains(body, "provider.example") {
		t.Errorf("status %d body %q, want 502 with no error text", code, body)
	}
}

// R37: no list or ranking route. Only the one-address route exists; any other path returns no loan data
// (not found, or bad request when it sits where an address belongs).
func TestRoutes_noListOrRankingRoute(t *testing.T) {
	h := server.New(testCfg(), fakeReader{})
	for _, path := range []string{
		"/api/health", "/api/health/", "/api/loans", "/api/loan", "/api/loans/top", "/api/health/list",
		"/api/health/at-risk", "/api/leaderboard", "/api/rank", "/api/health/0x000000000000000000000000000000000000dEaD/next",
	} {
		code, body := get(t, h, path)
		if (code != http.StatusNotFound && code != http.StatusBadRequest) || strings.Contains(body, "hasLoan") {
			t.Errorf("GET %s = %d %s, want 404 or 400 with no loan data", path, code, body)
		}
	}
}

func (f fakeReader) ReadBorrowAfter(context.Context, common.Address, *big.Int, *loan.Deposit) (loan.AfterView, error) {
	return loan.AfterView{}, errors.New("not used")
}

func (f fakeReader) ReadBorrowRate(context.Context) (*big.Int, error) {
	return nil, errors.New("not used")
}

func (f fakeReader) ReadStockReserves(context.Context) ([]loan.StockReserve, error) { return nil, nil }
