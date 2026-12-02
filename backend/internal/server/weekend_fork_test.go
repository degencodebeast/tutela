package server_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
	"tutela/backend/internal/weekend"
)

// WEEKEND_FACTS: the three Chainlink 24/7 feeds are on the fork, their description matches and the answer is positive.
func TestWeekendFeeds_threeFeedsOnFork(t *testing.T) {
	client, cfg := forktest.Setup(t)
	eth := ethclient.NewClient(client)
	// Anvil's next block takes the real clock, so the age is measured from the pinned block's own time.
	pinned, err := eth.HeaderByNumber(context.Background(), new(big.Int).SetUint64(cfg.ForkBlock))
	if err != nil {
		t.Fatal(err)
	}
	prices := weekend.FeedPrices(context.Background(), eth, time.Unix(int64(pinned.Time), 0))
	for _, sym := range []string{"NVDA", "TSLA", "GOOGL"} {
		q := prices[sym]
		if q.Price == nil || q.Price.Sign() <= 0 || q.Age <= 0 || q.Age > weekend.MaxFeedAge {
			t.Errorf("%s feed gave no usable price on the fork: %+v", sym, q)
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
	if r.State != "paused" || !r.HasLoan || len(r.Stocks) != 8 {
		t.Fatalf("response wrong: %s", body)
	}
	held := 0
	for _, s := range r.Stocks {
		if s.Held {
			held++
			if s.Symbol != "NVDAc" {
				t.Errorf("held stock %s, want NVDAc", s.Symbol)
			}
		}
		if s.Source != "perp" || s.EstimateUsd == nil || s.AgeSeconds == nil {
			t.Errorf("%s has no perp estimate: %+v", s.Symbol, s)
		}
	}
	nvda := r.Stocks[5]
	if held != 1 || nvda.Symbol != "NVDAc" || nvda.EstimateUsd == nil || *nvda.EstimateUsd != "156.26" || r.HealthFactorAtEstimate == nil || hits.Load() != 1 {
		t.Errorf("estimate or health at estimate missing, stub hits %d: %s", hits.Load(), body)
	}
}

// Friday 15:00 New York time: the feeds are still live, the pause starts at 20:00, so the warning window is open. The
// route gives the stressed health factor and the pause times, and makes no perp call, while the state stays "live".
func TestWeekendRoute_stagedLoanOnFork_fridayWindowGivesTheStressWhileLive(t *testing.T) {
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(context.Background(), client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	var hits atomic.Int32
	stub := perpStub(t, &hits)
	reader := loan.NewReader(client, cfg)
	now, _ := weekend.ClockFrom(true, "2026-12-04T20:00:00Z")
	move := func() (weekend.Move, bool) {
		return weekend.Move{Percent: big.NewRat(125, 10), Window: "test window"}, true
	}
	svc := weekend.Service{Loans: reader, Perp: weekend.NewPerpClient(stub.URL), Chain: ethclient.NewClient(client), Now: now, StressMove: move}
	code, body := get(t, server.New(cfg, reader, server.WithWeekend(svc)), "/api/weekend/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var r weekendJSON
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatal(err)
	}
	if r.State != "live" || !r.WarningWindow || !r.HasLoan {
		t.Fatalf("state, window or loan wrong: %s", body)
	}
	if r.PauseStart == nil || *r.PauseStart != "2026-12-05T01:00:00Z" || r.PauseEnd == nil || *r.PauseEnd != "2026-12-07T01:00:00Z" {
		t.Errorf("pause times: %v to %v", r.PauseStart, r.PauseEnd)
	}
	if r.HealthFactor == nil || r.HealthFactorStressed == nil || *r.HealthFactorStressed >= *r.HealthFactor || r.HealthFactorAtEstimate != nil || hits.Load() != 0 {
		t.Errorf("health now %v, stressed %v, at the estimate %v, stub hits %d", r.HealthFactor, r.HealthFactorStressed, r.HealthFactorAtEstimate, hits.Load())
	}
}

// With a move of 0 the per-reserve stress gives the spoke's own health factor for the staged loan (to a millionth). Moves above 0
// are compared with the spoke in contracts/test/fork/StressSpoke.t.sol, through weekend/testdata/stress-cases.json.
func TestStress_zeroMoveEqualsTheSpokesHealthFactorOnFork(t *testing.T) {
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(context.Background(), client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	in, err := loan.NewReader(client, cfg).ReadInputs(context.Background(), borrower)
	if err != nil {
		t.Fatal(err)
	}
	// The debt accrues interest between the spoke's account read and the reads of the loan's parts, so the two agree
	// to better than a millionth of a health factor, not to the last digit.
	got := weekend.Stress(in, new(big.Rat))
	diff := new(big.Int).Abs(new(big.Int).Sub(got, in.HealthFactor))
	if diff.Cmp(big.NewInt(1e12)) > 0 {
		t.Errorf("stress at 0 = %v, spoke = %v", got, in.HealthFactor)
	}
	if lower := weekend.Stress(in, big.NewRat(10, 1)); lower.Cmp(in.HealthFactor) >= 0 {
		t.Errorf("10%% lower gave %v, not under %v", lower, in.HealthFactor)
	}
}
