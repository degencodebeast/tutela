// Package gap finds the worst overnight gap per stock in a list of feed updates.
package gap

import (
	"math"
	"time"
)

// Update is one feed update: a unix time in seconds and a price.
type Update struct {
	Time  int64
	Price float64
}

// Rule says whether the step from prev to next crosses a market break (a night, weekend or holiday).
type Rule func(prev, next Update) bool

// AcrossPauses counts a step as a gap when the update before it came before a pause window start and the update
// after it came at or after that window's end. The windows come from the weekend package ([start, end) each).
func AcrossPauses(windows [][2]time.Time) Rule {
	return func(prev, next Update) bool {
		for _, w := range windows {
			if prev.Time < w[0].Unix() && next.Time >= w[1].Unix() {
				return true
			}
		}
		return false
	}
}

// Gap is the largest move across one break. Percent is signed and relative to Before. Date is the UTC date of After.
type Gap struct {
	Percent float64
	Date    string
	Before  float64
	After   float64
}

// Worst returns the break step with the largest absolute move. ok is false when no step crosses a break.
func Worst(updates []Update, rule Rule) (Gap, bool) {
	return pick(updates, rule, func(pct, best float64) bool { return math.Abs(pct) > math.Abs(best) })
}

// WorstFall returns the break step with the largest fall (the most negative move). ok is false when no step crosses a
// break or none of them falls.
func WorstFall(updates []Update, rule Rule) (Gap, bool) {
	g, ok := pick(updates, rule, func(pct, best float64) bool { return pct < best })
	return g, ok && g.Percent < 0
}

func pick(updates []Update, rule Rule, better func(pct, best float64) bool) (Gap, bool) {
	var best Gap
	found := false
	for i := 1; i < len(updates); i++ {
		prev, next := updates[i-1], updates[i]
		if prev.Price <= 0 || !rule(prev, next) {
			continue
		}
		pct := (next.Price - prev.Price) / prev.Price * 100
		if !found || better(pct, best.Percent) {
			best = Gap{Percent: pct, Date: dateOf(next.Time), Before: prev.Price, After: next.Price}
			found = true
		}
	}
	return best, found
}

// StockGap is the worst gap of one stock.
type StockGap struct {
	Symbol string
	// HistoryFrom is the UTC date of the stock's first feed update.
	HistoryFrom string
	Gap
}

// Source gives the worst gap of every stock, in a fixed order.
type Source interface {
	All() []StockGap
	// Window is the line that names the data window and its source, for the panel.
	Window() string
}
