package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/server"
	"tutela/backend/internal/weekend"
)

type fakeWeekend struct {
	view weekend.View
	err  error
}

func (f fakeWeekend) Read(context.Context, common.Address) (weekend.View, error) {
	return f.view, f.err
}

func rat(s string) *big.Rat { r, _ := new(big.Rat).SetString(s); return r }

type weekendJSON struct {
	Address                string  `json:"address"`
	Mode                   string  `json:"mode"`
	Label                  string  `json:"label"`
	State                  string  `json:"state"`
	HasLoan                bool    `json:"hasLoan"`
	WarningWindow          bool    `json:"warningWindow"`
	PauseStart             *string `json:"pauseStart"`
	PauseEnd               *string `json:"pauseEnd"`
	AsOf                   *string `json:"asOf"`
	HealthFactorStressed   *string `json:"healthFactorStressed"`
	StressPercent          *string `json:"stressPercent"`
	StressWindow           *string `json:"stressWindow"`
	HealthFactor           *string `json:"healthFactor"`
	HealthFactorAtEstimate *string `json:"healthFactorAtEstimate"`
	Stocks                 []struct {
		Symbol        string  `json:"symbol"`
		AavePriceUsd  string  `json:"aavePriceUsd"`
		EstimateUsd   *string `json:"estimatePriceUsd"`
		Source        string  `json:"source"`
		ChangePercent *string `json:"changePercent"`
		Held          bool    `json:"held"`
		AgeSeconds    *int64  `json:"ageSeconds"`
	} `json:"stocks"`
}

func weekendHandler(f fakeWeekend) http.Handler {
	return server.New(testCfg(), fakeReader{}, server.WithWeekend(f))
}

const someAddr = "/api/weekend/0x000000000000000000000000000000000000dEaD"

func TestWeekendRoute_pausedFeedsWithTwoStocks(t *testing.T) {
	view := weekend.View{
		State: weekend.StatePaused, HasLoan: true,
		HealthFactorNow:        rat2wad("2.0100"),
		HealthFactorAtEstimate: rat2wad("1.9584"),
		Stocks: []weekend.StockEstimate{
			{Symbol: "NVDAc", Aave: rat("180"), Estimate: rat("173.70"), Source: weekend.SourcePerp, ChangePercent: "-3.5", Held: true, Age: 125 * time.Second},
			{Symbol: "AAPLc", Aave: rat("250"), Source: weekend.SourceNone},
		},
	}
	code, body := get(t, weekendHandler(fakeWeekend{view: view}), someAddr)
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var r weekendJSON
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatal(err)
	}
	if r.State != "paused" || !r.HasLoan || r.Mode != "fork" || r.Label != "Replay on a copy of Base" || strings.ToLower(r.Address) != "0x000000000000000000000000000000000000dead" {
		t.Errorf("header fields: %+v", r)
	}
	if r.HealthFactor == nil || *r.HealthFactor != "2.01" || r.HealthFactorAtEstimate == nil || *r.HealthFactorAtEstimate != "1.95" {
		t.Errorf("health: %v %v", r.HealthFactor, r.HealthFactorAtEstimate)
	}
	if len(r.Stocks) != 2 {
		t.Fatalf("stocks: %d", len(r.Stocks))
	}
	n, a := r.Stocks[0], r.Stocks[1]
	if n.Symbol != "NVDAc" || n.AavePriceUsd != "180.00" || n.EstimateUsd == nil || *n.EstimateUsd != "173.70" || n.Source != "perp" || n.ChangePercent == nil || *n.ChangePercent != "-3.5" || !n.Held || n.AgeSeconds == nil || *n.AgeSeconds != 125 {
		t.Errorf("NVDAc = %+v", n)
	}
	if a.AavePriceUsd != "250.00" || a.EstimateUsd != nil || a.Source != "none" || a.ChangePercent != nil || a.Held || a.AgeSeconds != nil {
		t.Errorf("AAPLc = %+v", a)
	}
}

func TestWeekendRoute_openMarketAndNoLoanCarryNoStocks(t *testing.T) {
	for _, v := range []weekend.View{{State: weekend.StateLive}, {State: weekend.StatePaused}, {State: weekend.StateNoCalendar}} {
		code, body := get(t, weekendHandler(fakeWeekend{view: v}), someAddr)
		var r weekendJSON
		if code != http.StatusOK || json.Unmarshal([]byte(body), &r) != nil || r.State != string(v.State) || len(r.Stocks) != 0 || r.HealthFactorAtEstimate != nil {
			t.Errorf("%s: %d %s", v.State, code, body)
		}
		if !strings.Contains(body, `"stocks":[]`) {
			t.Errorf("stocks must be an empty list, got %s", body)
		}
	}
}

func TestWeekendRoute_warningWindowCarriesThePauseTimesAndTheStress(t *testing.T) {
	start := time.Date(2026, 12, 5, 1, 0, 0, 0, time.UTC)
	end := time.Date(2026, 12, 7, 1, 0, 0, 0, time.UTC)
	now := time.Date(2026, 12, 4, 20, 0, 0, 0, time.UTC)
	view := weekend.View{State: weekend.StateLive, WarningWindow: true, PauseStart: &start, PauseEnd: &end, Now: now, HasLoan: true,
		HealthFactorNow: rat2wad("1.4100"), HealthFactorStressed: rat2wad("1.2300"),
		Stress: &weekend.Move{Percent: rat("12.5"), Window: "test window"}}
	code, body := get(t, weekendHandler(fakeWeekend{view: view}), someAddr)
	var r weekendJSON
	if code != http.StatusOK || json.Unmarshal([]byte(body), &r) != nil {
		t.Fatalf("%d %s", code, body)
	}
	if r.State != "live" || !r.WarningWindow || r.PauseStart == nil || *r.PauseStart != "2026-12-05T01:00:00Z" || r.PauseEnd == nil || *r.PauseEnd != "2026-12-07T01:00:00Z" || r.AsOf == nil || *r.AsOf != "2026-12-04T20:00:00Z" {
		t.Errorf("window: %+v", r)
	}
	if r.HealthFactor == nil || *r.HealthFactor != "1.41" || r.HealthFactorStressed == nil || *r.HealthFactorStressed != "1.23" || r.HealthFactorAtEstimate != nil {
		t.Errorf("health: %v %v %v", r.HealthFactor, r.HealthFactorStressed, r.HealthFactorAtEstimate)
	}
	if r.StressPercent == nil || *r.StressPercent != "12.5" || r.StressWindow == nil || *r.StressWindow != "test window" {
		t.Errorf("stress: %v %v", r.StressPercent, r.StressWindow)
	}
}

func TestWeekendRoute_outsideTheWindowHasNoPauseTimes(t *testing.T) {
	code, body := get(t, weekendHandler(fakeWeekend{view: weekend.View{State: weekend.StateLive}}), someAddr)
	var r weekendJSON
	if code != http.StatusOK || json.Unmarshal([]byte(body), &r) != nil || r.WarningWindow || r.PauseStart != nil || r.PauseEnd != nil || r.AsOf != nil || r.HealthFactorStressed != nil {
		t.Errorf("%d %s", code, body)
	}
}

func TestWeekendRoute_badAddressAndReadError(t *testing.T) {
	if code, _ := get(t, weekendHandler(fakeWeekend{}), "/api/weekend/nope"); code != http.StatusBadRequest {
		t.Errorf("bad address: %d", code)
	}
	code, body := get(t, weekendHandler(fakeWeekend{err: errors.New("secret rpc http://x")}), someAddr)
	if code != http.StatusBadGateway || strings.Contains(body, "secret") {
		t.Errorf("read error: %d %s", code, body)
	}
}

func TestWeekendRoute_absentWithoutTheOption(t *testing.T) {
	if code, _ := get(t, server.New(testCfg(), fakeReader{}), someAddr); code != http.StatusNotFound {
		t.Errorf("code %d", code)
	}
}

func rat2wad(s string) *big.Int {
	r := rat(s)
	r.Mul(r, big.NewRat(1e18, 1))
	return new(big.Int).Quo(r.Num(), r.Denom())
}

// perpStub serves the recorded perp answer. No test here calls the real API.
func perpStub(t *testing.T, hits *atomic.Int32) *httptest.Server {
	t.Helper()
	body, err := os.ReadFile("../weekend/testdata/metaAndAssetCtxs.json")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestWeekendRoute_pausedCarriesWhetherTheGuardCanAct(t *testing.T) {
	stops := time.Date(2026, 12, 6, 2, 0, 0, 0, time.UTC)
	for _, c := range []struct {
		canAct bool
		age    time.Duration
	}{{true, 25 * time.Hour}, {false, 25*time.Hour + time.Second}} {
		canAct, age := c.canAct, c.age
		view := weekend.View{State: weekend.StatePaused, GuardCanAct: &canAct, GuardFeedAge: &age, GuardStopsAt: &stops}
		code, body := get(t, weekendHandler(fakeWeekend{view: view}), someAddr)
		var r struct {
			GuardCanAct         *bool   `json:"guardCanAct"`
			GuardFeedAgeSeconds *int64  `json:"guardFeedAgeSeconds"`
			GuardStopsAt        *string `json:"guardStopsAt"`
		}
		if code != http.StatusOK || json.Unmarshal([]byte(body), &r) != nil {
			t.Fatalf("%d %s", code, body)
		}
		if r.GuardCanAct == nil || *r.GuardCanAct != c.canAct || r.GuardFeedAgeSeconds == nil || *r.GuardFeedAgeSeconds != int64(c.age/time.Second) || r.GuardStopsAt == nil || *r.GuardStopsAt != "2026-12-06T02:00:00Z" {
			t.Errorf("canAct %v: %s", c.canAct, body)
		}
	}
	_, body := get(t, weekendHandler(fakeWeekend{view: weekend.View{State: weekend.StateLive}}), someAddr)
	if !strings.Contains(body, `"guardCanAct":null`) {
		t.Errorf("live view must carry null guard fields: %s", body)
	}
}
