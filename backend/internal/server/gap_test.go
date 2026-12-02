package server_test

import (
	"encoding/json"
	"net/http"
	"testing"

	"tutela/backend/internal/gap"
	"tutela/backend/internal/server"
)

type fakeGaps []gap.StockGap

func (f fakeGaps) All() []gap.StockGap { return f }
func (f fakeGaps) Window() string      { return "Chainlink feed data on Base, Sep 1 to Dec 1, 2026" }

func TestGapRouteReturnsWorstGapAndDatePerStock(t *testing.T) {
	src := fakeGaps{
		{Symbol: "NVDA", HistoryFrom: "2026-09-01", Gap: gap.Gap{Percent: -7.126, Date: "2026-10-09", Before: 201.5, After: 187.14}},
		{Symbol: "TSLA", HistoryFrom: "2026-09-17", Gap: gap.Gap{Percent: 4.504, Date: "2026-09-04", Before: 330.1, After: 344.97}},
	}
	code, body := get(t, server.New(deployedCfg(), fakeReader{}, server.WithGaps(src)), "/api/gap")
	if code != http.StatusOK {
		t.Fatalf("status %d body %s", code, body)
	}
	var out struct {
		Window string `json:"window"`
		Stocks []struct {
			Symbol, Percent, Direction, Date, HistoryFrom, Before, After string
		} `json:"stocks"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if out.Window != "Chainlink feed data on Base, Sep 1 to Dec 1, 2026" {
		t.Fatalf("window %q", out.Window)
	}
	if len(out.Stocks) != 2 {
		t.Fatalf("stocks %+v", out.Stocks)
	}
	n, s := out.Stocks[0], out.Stocks[1]
	if n.Symbol != "NVDA" || n.Percent != "7.13" || n.Direction != "down" || n.Date != "2026-10-09" || n.HistoryFrom != "2026-09-01" || n.Before != "201.50" || n.After != "187.14" {
		t.Fatalf("nvda %+v", n)
	}
	if s.Symbol != "TSLA" || s.Percent != "4.50" || s.Direction != "up" || s.Date != "2026-09-04" || s.HistoryFrom != "2026-09-17" || s.Before != "330.10" || s.After != "344.97" {
		t.Fatalf("tsla %+v", s)
	}
}

func TestGapRouteNotReadyWithoutASource(t *testing.T) {
	code, _ := get(t, server.New(deployedCfg(), fakeReader{}), "/api/gap")
	if code != http.StatusServiceUnavailable {
		t.Fatalf("status %d", code)
	}
}
