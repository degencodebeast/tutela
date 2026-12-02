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
func TestPaused(t *testing.T) {
	cases := []struct {
		name   string
		utc    string
		paused bool
	}{
		{"Fri Nov 20 19:59 EST, live", "2026-11-21T00:59:00Z", false},
		{"Fri Nov 20 20:00 EST, pause starts", "2026-11-21T01:00:00Z", true},
		{"Sat noon", "2026-12-05T17:00:00Z", true},
		{"Sun Nov 22 19:59 EST, still paused", "2026-11-23T00:59:00Z", true},
		{"Sun Nov 22 20:00 EST, feed back", "2026-11-23T01:00:00Z", false},
		{"Tue Dec 1 23:00 EST, live at night", "2026-12-02T04:00:00Z", false},
		{"Wed Dec 2 10:00 EST, live", "2026-12-02T15:00:00Z", false},
		{"Wed Nov 25 19:59 EST, live before Thanksgiving", "2026-11-26T00:59:00Z", false},
		{"Wed Nov 25 20:00 EST, Thanksgiving pause starts", "2026-11-26T01:00:00Z", true},
		{"Thu Nov 26 noon, Thanksgiving", "2026-11-26T17:00:00Z", true},
		{"Thu Nov 26 19:59 EST, Thanksgiving", "2026-11-27T00:59:00Z", true},
		{"Thu Nov 26 20:00 EST, Thanksgiving over", "2026-11-27T01:00:00Z", false},
		{"Fri Oct 9 2026 17:00 EDT, market closed but feed live", "2026-10-09T21:00:00Z", false},
		{"Sun Sep 6 2026 noon, Labor Day weekend", "2026-09-06T16:00:00Z", true},
		{"Mon Sep 7 2026 Labor Day 19:59 EDT, paused", "2026-09-07T23:59:00Z", true},
		{"Mon Sep 7 2026 Labor Day 20:00 EDT, feeds resume", "2026-09-08T00:00:00Z", false},
		{"Fri Nov 27 early close, 13:30 EST is live", "2026-11-27T18:30:00Z", false},
		{"Thu Dec 24 early close, 14:00 EST is live", "2026-12-24T19:00:00Z", false},
		{"Thu Dec 24 19:59 EST, live before Christmas", "2026-12-25T00:59:00Z", false},
		{"Thu Dec 24 20:00 EST, Christmas pause starts", "2026-12-25T01:00:00Z", true},
		{"Fri Dec 25 21:00 EST, Christmas joined to weekend", "2026-12-26T02:00:00Z", true},
		{"Sun Dec 27 19:59 EST, still paused", "2026-12-28T00:59:00Z", true},
		{"Sun Dec 27 20:00 EST, feed back", "2026-12-28T01:00:00Z", false},
		{"Mon Jan 19 2026 holiday, noon, joined to weekend", "2026-01-19T17:00:00Z", true},
		{"Mon Jan 19 2026 19:59 EST", "2026-01-20T00:59:00Z", true},
		{"Mon Jan 19 2026 20:00 EST", "2026-01-20T01:00:00Z", false},
		{"Sat Mar 7 2026, before the DST change", "2026-03-07T20:00:00Z", true},
		{"Sun Mar 8 2026 19:59 EDT (23:59 UTC), paused", "2026-03-08T23:59:00Z", true},
		{"Sun Mar 8 2026 20:00 EDT (00:00 UTC), feed back", "2026-03-09T00:00:00Z", false},
		{"Fri Mar 6 2026 19:59 EST (00:59 UTC), live", "2026-03-07T00:59:00Z", false},
		{"Fri Mar 6 2026 20:00 EST (01:00 UTC), paused", "2026-03-07T01:00:00Z", true},
		{"Sat Oct 31 2026 (EDT), noon", "2026-10-31T16:00:00Z", true},
		{"Sun Nov 1 2026 19:59 EST (00:59 UTC Nov 2), paused", "2026-11-02T00:59:00Z", true},
		{"Sun Nov 1 2026 20:00 EST (01:00 UTC Nov 2), feed back", "2026-11-02T01:00:00Z", false},
		{"Fri Oct 30 2026 19:59 EDT (23:59 UTC), live", "2026-10-30T23:59:00Z", false},
		{"Fri Oct 30 2026 20:00 EDT (00:00 UTC Oct 31), paused", "2026-10-31T00:00:00Z", true},
		{"Thu Nov 25 2027 noon, holiday", "2027-11-25T17:00:00Z", true},
		{"Mon Jul 5 2027 noon, holiday joined to weekend", "2027-07-05T16:00:00Z", true},
		{"Tue Jul 6 2027 noon, live", "2027-07-06T16:00:00Z", false},
	}
	for _, c := range cases {
		got, err := Paused(at(t, c.utc))
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got != c.paused {
			t.Errorf("%s: paused = %v, want %v", c.name, got, c.paused)
		}
	}
}

func TestPaused_yearOutsideCalendarIsAnError(t *testing.T) {
	for _, s := range []string{"2025-12-02T15:00:00Z", "2028-01-04T15:00:00Z"} {
		if _, err := Paused(at(t, s)); !errors.Is(err, ErrNoCalendar) {
			t.Errorf("%s: err = %v, want ErrNoCalendar", s, err)
		}
	}
}

func TestPauseWindows(t *testing.T) {
	w := func(a, b string) [2]time.Time { return [2]time.Time{at(t, a), at(t, b)} }
	// Thanksgiving week 2026: a one-day closure alone, then the weekend with the early close before it.
	got, err := PauseWindows(at(t, "2026-11-23T02:00:00Z"), at(t, "2026-11-30T00:00:00Z"))
	if err != nil {
		t.Fatal(err)
	}
	want := [][2]time.Time{
		w("2026-11-26T01:00:00Z", "2026-11-27T01:00:00Z"), // Wed 20:00 EST to Thu 20:00 EST
		w("2026-11-28T01:00:00Z", "2026-11-30T01:00:00Z"), // Fri Nov 27 20:00 EST to Sun Nov 29 20:00 EST
	}
	if len(got) != len(want) {
		t.Fatalf("windows = %v, want %v", got, want)
	}
	for i := range want {
		if !got[i][0].Equal(want[i][0]) || !got[i][1].Equal(want[i][1]) {
			t.Errorf("window %d = %v, want %v", i, got[i], want[i])
		}
	}

	// Christmas 2026 joins the weekend into one window; a Monday holiday joins on the other side.
	got, err = PauseWindows(at(t, "2026-12-21T02:00:00Z"), at(t, "2026-12-29T00:00:00Z"))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got[0][0].Equal(at(t, "2026-12-25T01:00:00Z")) || !got[0][1].Equal(at(t, "2026-12-28T01:00:00Z")) {
		t.Errorf("Christmas windows = %v", got)
	}
	got, err = PauseWindows(at(t, "2026-01-14T02:00:00Z"), at(t, "2026-01-22T00:00:00Z"))
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !got[0][0].Equal(at(t, "2026-01-17T01:00:00Z")) || !got[0][1].Equal(at(t, "2026-01-20T01:00:00Z")) {
		t.Errorf("Martin Luther King Day windows = %v", got)
	}

	// A range with no pause gives no windows; the end of the range is exclusive.
	got, err = PauseWindows(at(t, "2026-12-01T15:00:00Z"), at(t, "2026-12-04T15:00:00Z"))
	if err != nil || len(got) != 0 {
		t.Errorf("midweek windows = %v, err %v", got, err)
	}
	got, _ = PauseWindows(at(t, "2026-11-22T00:00:00Z"), at(t, "2026-11-21T01:00:00Z"))
	if len(got) != 0 {
		t.Errorf("empty range windows = %v", got)
	}

	if _, err := PauseWindows(at(t, "2025-12-01T00:00:00Z"), at(t, "2025-12-05T00:00:00Z")); !errors.Is(err, ErrNoCalendar) {
		t.Errorf("unknown year err = %v", err)
	}
}
