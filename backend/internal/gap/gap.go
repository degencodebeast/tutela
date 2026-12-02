// Package gap finds the worst overnight gap per stock in a list of feed updates.
package gap

import (
	"math"
	"sort"
	"time"
)

// Update is one feed update: a unix time in seconds and a price.
type Update struct {
	Time  int64
	Price float64
}

// Step is one move across a market break: the update before it and the update after it.
type Step struct{ Before, After Update }

// Rule lists the steps of a time-ordered list of updates that cross a market break (a night, weekend or holiday).
type Rule func(updates []Update) []Step

// AcrossPauses gives one step for each pause window [start, end): Before is the last update with Time < start and After
// is the first update with Time >= end. An update stamped inside a window changes neither. A window with no update on
// one side is skipped. The windows come from the weekend package.
func AcrossPauses(windows [][2]time.Time) Rule {
	return func(updates []Update) []Step {
		var steps []Step
		for _, w := range windows {
			start, end := w[0].Unix(), w[1].Unix()
			// first index with Time >= start, and first index with Time >= end (the list is time-ordered)
			i := sort.Search(len(updates), func(k int) bool { return updates[k].Time >= start })
			j := sort.Search(len(updates), func(k int) bool { return updates[k].Time >= end })
			if i == 0 || j == len(updates) {
				continue
			}
			steps = append(steps, Step{Before: updates[i-1], After: updates[j]})
		}
		return steps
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
	for _, st := range rule(updates) {
		if st.Before.Price <= 0 {
			continue
		}
		pct := (st.After.Price - st.Before.Price) / st.Before.Price * 100
		if !found || better(pct, best.Percent) {
			best = Gap{Percent: pct, Date: dateOf(st.After.Time), Before: st.Before.Price, After: st.After.Price}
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
