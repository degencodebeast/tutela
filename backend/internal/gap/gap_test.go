package gap_test

import (
	"testing"

	"tutela/backend/internal/gap"
)

const h = int64(3600)

// day1 is 2026-09-01 00:00 UTC.
const day1 = int64(1788220800)

func TestWorstPicksLargestAbsoluteJumpAcrossASessionBreak(t *testing.T) {
	ups := []gap.Update{
		{Time: day1, Price: 100},
		{Time: day1 + 1*h, Price: 90},  // -10% but inside a session
		{Time: day1 + 20*h, Price: 99}, // +10% across a break (before 90)
		{Time: day1 + 21*h, Price: 99.5},
		{Time: day1 + 24*h + 40*h, Price: 79.6}, // -20% across a break, date day1+64h
	}
	g, ok := gap.Worst(ups, gap.QuietBreak(10*h))
	if !ok {
		t.Fatal("no gap")
	}
	if g.Before != 99.5 || g.After != 79.6 {
		t.Fatalf("before %v after %v", g.Before, g.After)
	}
	if g.Percent > -19.9 || g.Percent < -20.1 {
		t.Fatalf("percent %v", g.Percent)
	}
	if g.Date != "2026-09-03" {
		t.Fatalf("date %q", g.Date)
	}
}

func TestWorstRiseCountsAndKeepsItsSign(t *testing.T) {
	ups := []gap.Update{{Time: day1, Price: 50}, {Time: day1 + 12*h, Price: 60}}
	g, ok := gap.Worst(ups, gap.QuietBreak(10*h))
	if !ok || g.Percent < 19.9 || g.Percent > 20.1 {
		t.Fatalf("gap %+v ok %v", g, ok)
	}
}

func TestWorstNoBreakGivesNoGap(t *testing.T) {
	ups := []gap.Update{{Time: day1, Price: 50}, {Time: day1 + 1*h, Price: 60}}
	if _, ok := gap.Worst(ups, gap.QuietBreak(10*h)); ok {
		t.Fatal("expected no gap")
	}
	if _, ok := gap.Worst(nil, gap.QuietBreak(10*h)); ok {
		t.Fatal("expected no gap for empty input")
	}
}

func TestWorstUsesAnyRuleThatIsPluggedIn(t *testing.T) {
	ups := []gap.Update{{Time: day1, Price: 10}, {Time: day1 + h, Price: 12}, {Time: day1 + 2*h, Price: 11}}
	everyPair := func(prev, next gap.Update) bool { return true }
	g, _ := gap.Worst(ups, everyPair)
	if g.Before != 10 || g.After != 12 {
		t.Fatalf("%+v", g)
	}
}
