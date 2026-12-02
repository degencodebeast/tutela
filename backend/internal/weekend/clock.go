// Package weekend is the weekend line: an offchain market-hours clock, the perp and Chainlink prices for each
// stock, and the loan's health factor at those prices. It is not the contract's 25 hour rule.
package weekend

import (
	"errors"
	"time"
)

// ErrNoCalendar means the date is in a year the holiday table does not cover. The clock never guesses.
var ErrNoCalendar = errors.New("no market calendar for this year")

type day struct {
	month time.Month
	day   int
}

// NYSE full-day closures and 13:00 early closes (America/New_York), from the exchange calendar read 2026-12-02.
var closures = map[int]map[day]bool{
	2026: set(
		day{1, 1}, day{1, 19}, day{2, 16}, day{4, 3}, day{5, 25}, day{6, 19}, day{7, 3}, day{9, 7}, day{11, 26}, day{12, 25}),
	2027: set(
		day{1, 1}, day{1, 18}, day{2, 15}, day{3, 26}, day{5, 31}, day{6, 18}, day{7, 5}, day{9, 6}, day{11, 25}, day{12, 24}),
}

var earlyCloses = map[int]map[day]bool{
	2026: set(day{11, 27}, day{12, 24}),
	2027: set(day{11, 26}),
}

func set(days ...day) map[day]bool {
	m := make(map[day]bool, len(days))
	for _, d := range days {
		m[d] = true
	}
	return m
}

var newYork = mustZone("America/New_York")

func mustZone(name string) *time.Location {
	loc, err := time.LoadLocation(name)
	if err != nil {
		panic(err)
	}
	return loc
}

// MarketOpen reports whether the US regular session is open at t: Monday to Friday, 09:30 to 16:00 New York time
// (13:00 on an early close day), and not a closure day. Years outside the table give ErrNoCalendar.
func MarketOpen(t time.Time) (bool, error) {
	ny := t.In(newYork)
	if _, known := closures[ny.Year()]; !known {
		return false, ErrNoCalendar
	}
	if wd := ny.Weekday(); wd == time.Saturday || wd == time.Sunday {
		return false, nil
	}
	d := day{ny.Month(), ny.Day()}
	if closures[ny.Year()][d] {
		return false, nil
	}
	closeAt := 16 * 60
	if earlyCloses[ny.Year()][d] {
		closeAt = 13 * 60
	}
	minutes := ny.Hour()*60 + ny.Minute()
	return minutes >= 9*60+30 && minutes < closeAt, nil
}
