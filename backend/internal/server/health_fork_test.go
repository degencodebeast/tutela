package server_test

import (
	"context"
	"math/big"
	"net/http"
	"strconv"
	"strings"
	"testing"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

// R17 on the fork: the staged loan (10 NVDAc, debt sized to fork.StagedHealthFactor, 1.105, shown as 1.10) read through
// the real spoke and oracle. A stock-only loan has margin 1 - 1/HF = 9.50%, and its one stock liquidates at price / HF.
func TestHealthRoute_stagedLoanOnFork_readsHealthFactorLiquidationPriceAndMargin(t *testing.T) {
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(context.Background(), client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	code, body := get(t, server.New(cfg, loan.NewReader(client, cfg)), "/api/health/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	r := decodeHealth(t, body)
	if !r.HasLoan || *r.HealthFactor != "1.10" || r.Mode != "fork" || r.Label != "Replay on a copy of Base" {
		t.Fatalf("response wrong: %s", body)
	}
	if len(r.Stocks) != 1 || r.Stocks[0].Symbol != "NVDAc" || r.Stocks[0].Amount != "10.00000000" {
		t.Fatalf("want one NVDAc line with 10 tokens: %s", body)
	}
	price := mustFloat(t, r.Stocks[0].PriceUsd)
	staged, _ := new(big.Float).Quo(new(big.Float).SetInt(fork.StagedHealthFactor), big.NewFloat(1e18)).Float64()
	liq, drop, margin := mustFloat(t, *r.Stocks[0].LiquidationPriceUsd), mustFloat(t, *r.Stocks[0].DropPercent), mustFloat(t, *r.MarginPercent)
	if want := price / staged; liq < want-0.02 || liq > want+0.02 {
		t.Errorf("liquidation price %v, want about %v (price %v / staged %v)", liq, want, price, staged)
	}
	wantMargin := (1 - 1/staged) * 100
	if drop < wantMargin-0.1 || drop > wantMargin+0.1 || margin < wantMargin-0.1 || margin > wantMargin+0.1 {
		t.Errorf("drop %v margin %v, want about %v (1 - 1/staged, rounded down)", drop, margin, wantMargin)
	}
}

func TestHealthRoute_addressWithNoLoanOnFork(t *testing.T) {
	client, cfg := forktest.Setup(t)
	code, body := get(t, server.New(cfg, loan.NewReader(client, cfg)), "/api/health/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusOK || decodeHealth(t, body).HasLoan {
		t.Errorf("status %d body %s, want ok and no loan", code, body)
	}
}

// R34 on the health route: a dead RPC with a key in its address gives a fixed error and no part of the address.
func TestHealthRoute_rpcFailure_neverEchoesRpcURL(t *testing.T) {
	_, cfg := forktest.Setup(t)
	const secret = "SECRET-KEY-9f8e7d"
	reader, err := loan.Dial(context.Background(), "http://127.0.0.1:1/"+secret, cfg)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	code, body := get(t, server.New(cfg, reader), "/api/health/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway || strings.Contains(body, secret) || strings.Contains(body, "127.0.0.1:1") {
		t.Errorf("status %d body %q, want 502 with no RPC address", code, body)
	}
}

func mustFloat(t *testing.T, s string) float64 {
	t.Helper()
	f, err := strconv.ParseFloat(s, 64)
	if err != nil {
		t.Fatalf("not a number %q", s)
	}
	return f
}
