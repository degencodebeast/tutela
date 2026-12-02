package weekend

import (
	"errors"
	"testing"
	"time"
)

func at(t *testing.T, s string) time.Time {
	t.Helper()
	ts, err := time.Parse(time.RFC3339, s)
	if err != nil {
		t.Fatal(err)
	}
	return ts
}

// Times are written in UTC; the comment gives the New York time they stand for.
func TestMarketOpen(t *testing.T) {
	cases := []struct {
		name string
		utc  string
		open bool
	}{
		{"Wed 10:00 EST", "2026-12-02T15:00:00Z", true},
		{"Wed 09:29 EST, before the bell", "2026-12-02T14:29:00Z", false},
		{"Wed 09:30 EST, the bell", "2026-12-02T14:30:00Z", true},
		{"Wed 15:59 EST", "2026-12-02T20:59:00Z", true},
		{"Wed 16:00 EST, the close", "2026-12-02T21:00:00Z", false},
		{"Saturday noon", "2026-12-05T17:00:00Z", false},
		{"Sunday noon", "2026-12-06T17:00:00Z", false},
		{"Fri Dec 25 holiday, noon", "2026-12-25T17:00:00Z", false},
		{"Thu Nov 26 Thanksgiving, noon", "2026-11-26T17:00:00Z", false},
		{"Fri Nov 27 early close, 12:59 EST", "2026-11-27T17:59:00Z", true},
		{"Fri Nov 27 early close, 13:00 EST", "2026-11-27T18:00:00Z", false},
		{"Thu Dec 24 early close, 13:00 EST", "2026-12-24T18:00:00Z", false},
		{"Mon Jul 6 2026 summer, 09:30 EDT is 13:30 UTC", "2026-07-06T13:30:00Z", true},
		{"Mon Jul 6 2026 summer, 09:29 EDT", "2026-07-06T13:29:00Z", false},
		{"Fri Jul 3 2026 holiday", "2026-07-03T16:00:00Z", false},
		{"Fri Nov 26 2027 early close, 13:00 EST", "2027-11-26T18:00:00Z", false},
		{"Thu Nov 25 2027 holiday", "2027-11-25T17:00:00Z", false},
		{"Mon Jul 5 2027 holiday", "2027-07-05T16:00:00Z", false},
	}
	for _, c := range cases {
		got, err := MarketOpen(at(t, c.utc))
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got != c.open {
			t.Errorf("%s: open = %v, want %v", c.name, got, c.open)
		}
	}
}

func TestMarketOpen_yearOutsideCalendarIsAnError(t *testing.T) {
	for _, s := range []string{"2025-12-02T15:00:00Z", "2028-01-04T15:00:00Z"} {
		if _, err := MarketOpen(at(t, s)); !errors.Is(err, ErrNoCalendar) {
			t.Errorf("%s: err = %v, want ErrNoCalendar", s, err)
		}
	}
}
