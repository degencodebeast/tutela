package server_test

import (
	"context"
	"encoding/json"
	"net/http"
	"sync/atomic"
	"testing"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
	"tutela/backend/internal/weekend"
)

// WEEKEND_FACTS: the three Chainlink 24/7 feeds are on the fork, their description matches and the answer is positive.
func TestWeekendFeeds_threeFeedsOnFork(t *testing.T) {
	client, _ := forktest.Setup(t)
	prices := weekend.FeedPrices(context.Background(), ethclient.NewClient(client))
	for _, sym := range []string{"NVDA", "TSLA", "GOOGL"} {
		if prices[sym] == nil || prices[sym].Sign() <= 0 {
			t.Errorf("%s feed gave no positive price on the fork", sym)
		}
	}
}

// The weekend route on the fork: the staged loan (10 NVDAc), a Saturday clock, the recorded perp answer from a local stub.
func TestWeekendRoute_stagedLoanOnFork_usesPerpEstimate(t *testing.T) {
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(context.Background(), client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	var hits atomic.Int32
	stub := perpStub(t, &hits)
	reader := loan.NewReader(client, cfg)
	now, _ := weekend.ClockFrom(true, "2026-12-05T17:00:00Z")
	svc := weekend.Service{Loans: reader, Perp: weekend.NewPerpClient(stub.URL), Chain: ethclient.NewClient(client), Now: now}
	code, body := get(t, server.New(cfg, reader, server.WithWeekend(svc)), "/api/weekend/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var r weekendJSON
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatal(err)
	}
	if r.State != "closed" || !r.HasLoan || len(r.Stocks) != 1 || r.Stocks[0].Symbol != "NVDAc" || r.Stocks[0].Source != "perp" {
		t.Fatalf("response wrong: %s", body)
	}
	if r.Stocks[0].EstimateUsd == nil || *r.Stocks[0].EstimateUsd != "156.26" || r.HealthFactorAtEstimate == nil || hits.Load() != 1 {
		t.Errorf("estimate or health at estimate missing, stub hits %d: %s", hits.Load(), body)
	}
}
