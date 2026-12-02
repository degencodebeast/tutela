// Package gap finds the worst overnight gap per stock in a list of feed updates.
package gap

import "math"

// Update is one feed update: a unix time in seconds and a price.
type Update struct {
	Time  int64
	Price float64
}

// Rule says whether the step from prev to next crosses a market break (a night, weekend or holiday).
type Rule func(prev, next Update) bool

// QuietBreak counts a step as a break when the feed was quiet for at least minQuiet seconds.
func QuietBreak(minQuiet int64) Rule {
	return func(prev, next Update) bool { return next.Time-prev.Time >= minQuiet }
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
	var best Gap
	found := false
	for i := 1; i < len(updates); i++ {
		prev, next := updates[i-1], updates[i]
		if prev.Price <= 0 || !rule(prev, next) {
			continue
		}
		pct := (next.Price - prev.Price) / prev.Price * 100
		if !found || math.Abs(pct) > math.Abs(best.Percent) {
			best = Gap{Percent: pct, Date: dateOf(next.Time), Before: prev.Price, After: next.Price}
			found = true
		}
	}
	return best, found
}

// StockGap is the worst gap of one stock.
type StockGap struct {
	Symbol string
	Gap
}

// Source gives the worst gap of every stock, in a fixed order.
type Source interface {
	All() []StockGap
}
