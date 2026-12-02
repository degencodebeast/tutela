package gap

import (
	"encoding/json"
	"fmt"
	"strconv"
)

// Result is the committed, pinned gap history: one JSON file, rebuilt by cmd/gaphistory. The server and the
// stress number of the Friday warning both read it.
type Result struct {
	Window  ResultWindow  `json:"window"`
	Source  ResultSource  `json:"source"`
	Stocks  []ResultStock `json:"stocks"`
	Largest ResultLargest `json:"largest"`
	// LargestFall is the largest fall of any stock: the number a loan is stressed with. Empty when no stock fell.
	LargestFall ResultLargest `json:"largestFall"`
}

// ResultWindow is the pinned window. Text is the line the panel shows.
type ResultWindow struct {
	From      string `json:"from"`
	To        string `json:"to"`
	FromBlock uint64 `json:"fromBlock"`
	ToBlock   uint64 `json:"toBlock"`
	Text      string `json:"text"`
}

// ResultSource names where the prices come from: the spoke, its oracle, and per stock the proxy and aggregators.
type ResultSource struct {
	Spoke  string `json:"spoke"`
	Oracle string `json:"oracle"`
	Note   string `json:"note"`
}

// ResultStock is one stock: its feed chain and its worst gap. Percent is signed and relative to Before.
type ResultStock struct {
	Symbol      string   `json:"symbol"`
	Reserve     int      `json:"reserve"`
	Proxy       string   `json:"proxy"`
	Aggregators []string `json:"aggregators"`
	HistoryFrom string   `json:"historyFrom"`
	Updates     int      `json:"updates"`
	Percent     string   `json:"percent"`
	Date        string   `json:"date"`
	Before      string   `json:"before"`
	After       string   `json:"after"`
	// FallPercent and FallDate are the stock's worst fall across a pause (negative percent); empty when it never fell.
	FallPercent string `json:"fallPercent"`
	FallDate    string `json:"fallDate"`
}

// ResultLargest is the largest move of one kind of any stock, signed.
type ResultLargest struct {
	Symbol  string `json:"symbol"`
	Percent string `json:"percent"`
	Date    string `json:"date"`
}

// ParseResult reads a result file.
func ParseResult(b []byte) (Result, error) {
	var r Result
	if err := json.Unmarshal(b, &r); err != nil {
		return Result{}, fmt.Errorf("gap result: %w", err)
	}
	if len(r.Stocks) == 0 || r.Window.Text == "" {
		return Result{}, fmt.Errorf("gap result: no stocks or no window text")
	}
	return r, nil
}

// FromResult serves the stocks of a result as a Source.
func FromResult(r Result) (Source, error) {
	out := fixed{window: r.Window.Text}
	for _, s := range r.Stocks {
		pct, err := strconv.ParseFloat(s.Percent, 64)
		if err != nil {
			return nil, fmt.Errorf("gap result: percent of %s: %w", s.Symbol, err)
		}
		before, err := strconv.ParseFloat(s.Before, 64)
		if err != nil {
			return nil, fmt.Errorf("gap result: before of %s: %w", s.Symbol, err)
		}
		after, err := strconv.ParseFloat(s.After, 64)
		if err != nil {
			return nil, fmt.Errorf("gap result: after of %s: %w", s.Symbol, err)
		}
		out.gaps = append(out.gaps, StockGap{Symbol: s.Symbol, HistoryFrom: s.HistoryFrom, Gap: Gap{Percent: pct, Date: s.Date, Before: before, After: after}})
	}
	return out, nil
}

type fixed struct {
	gaps   []StockGap
	window string
}

func (f fixed) All() []StockGap { return f.gaps }
func (f fixed) Window() string  { return f.window }
