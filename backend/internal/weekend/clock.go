// Package weekend is the weekend line: an offchain feed pause calendar, the perp and Chainlink prices for each
// stock, and the loan's health factor at those prices. It is not the contract's 25 hour rule.
package weekend

import (
	"errors"
	"sort"
	"time"
)

// ErrNoCalendar means the date is in a year the holiday table does not cover. The clock never guesses.
var ErrNoCalendar = errors.New("no market calendar for this year")

type day struct {
	month time.Month
	day   int
}

// NYSE full-day closures (America/New_York), from the exchange calendar read 2026-12-02. Early closes are left out on
// purpose: they do not pause the feeds.
var closures = map[int]map[day]bool{
	2026: set(
		day{1, 1}, day{1, 19}, day{2, 16}, day{4, 3}, day{5, 25}, day{6, 19}, day{7, 3}, day{9, 7}, day{11, 26}, day{12, 25}),
	2027: set(
		day{1, 1}, day{1, 18}, day{2, 15}, day{3, 26}, day{5, 31}, day{6, 18}, day{7, 5}, day{9, 6}, day{11, 25}, day{12, 24}),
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

// The feed pause calendar is the one owner of when the stock price feeds are quiet. Aave's stock prices come from
// 24/5 push feeds: they keep updating on weekday evenings and nights, and pause from Friday 20:00 to Sunday 20:00
// New York time and on full-day market closures. The feeds' only quiet stretches of more than a day are weekends and
// holidays. A full-day closure D pauses the feed from 20:00 the evening before to 20:00 on D, which is the 24/5 session
// boundary, so it joins a weekend window with no gap. Early closes do not pause the feed.
//
// Feeds resume at exactly 20:00 on a closure day (checked against Sep to Nov 2026 feed rounds); the start is nominal,
// since a deviation feed just thins out before it. Not modelled: a nightly one-hour pause. A change to 23/5 trading
// from 2026-12-06 is unconfirmed for these feeds; adding it is a one-table change after a feed read confirms it.
const pauseHour = 20

// PauseWindows returns the feed pause windows that overlap [from, to), each as [start, end) in UTC, sorted, with
// touching windows merged. A year outside the table gives ErrNoCalendar.
func PauseWindows(from, to time.Time) ([][2]time.Time, error) {
	if _, known := closures[from.In(newYork).Year()]; !known {
		return nil, ErrNoCalendar
	}
	if _, known := closures[to.In(newYork).Year()]; !known {
		return nil, ErrNoCalendar
	}
	if !from.Before(to) {
		return nil, nil
	}
	f, l := from.In(newYork), to.In(newYork)
	first := time.Date(f.Year(), f.Month(), f.Day()-4, 12, 0, 0, 0, newYork)
	last := time.Date(l.Year(), l.Month(), l.Day()+2, 12, 0, 0, 0, newYork)
	at20 := func(d time.Time, offset int) time.Time {
		return time.Date(d.Year(), d.Month(), d.Day()+offset, pauseHour, 0, 0, 0, newYork)
	}
	var raw [][2]time.Time // in order of start, since days are walked in order and every window starts at or after its day's offset
	for d := first; !d.After(last); d = time.Date(d.Year(), d.Month(), d.Day()+1, 12, 0, 0, 0, newYork) {
		wd := d.Weekday()
		if wd == time.Friday {
			raw = append(raw, [2]time.Time{at20(d, 0), at20(d, 2)})
		}
		if wd != time.Saturday && wd != time.Sunday && closures[d.Year()][day{d.Month(), d.Day()}] {
			raw = append(raw, [2]time.Time{at20(d, -1), at20(d, 0)})
		}
	}
	sort.Slice(raw, func(i, j int) bool { return raw[i][0].Before(raw[j][0]) })
	var out [][2]time.Time
	for _, w := range raw {
		if n := len(out); n > 0 && !w[0].After(out[n-1][1]) {
			if w[1].After(out[n-1][1]) {
				out[n-1][1] = w[1]
			}
			continue
		}
		out = append(out, w)
	}
	var in [][2]time.Time
	for _, w := range out {
		if w[0].Before(to) && w[1].After(from) {
			in = append(in, [2]time.Time{w[0].UTC(), w[1].UTC()})
		}
	}
	return in, nil
}

// Paused reports whether the stock price feeds are paused at t. Years outside the table give ErrNoCalendar.
func Paused(t time.Time) (bool, error) {
	ws, err := PauseWindows(t, t.Add(time.Nanosecond))
	if err != nil {
		return false, err
	}
	return len(ws) > 0, nil
}
