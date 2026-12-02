package gap_test

import (
	"testing"
	"time"

	"tutela/backend/internal/gap"
)

const h = int64(3600)

// day1 is 2026-09-01 00:00 UTC.
const day1 = int64(1788220800)

// Windows: day1+10h to day1+16h, and day1+30h to day1+50h.
func at(unix int64) time.Time { return time.Unix(unix, 0).UTC() }

var windows = [][2]time.Time{{at(day1 + 10*h), at(day1 + 16*h)}, {at(day1 + 30*h), at(day1 + 50*h)}}

func TestWorstTakesLargestMoveAcrossAPauseWindow(t *testing.T) {
	ups := []gap.Update{
		{Time: day1, Price: 100},
		{Time: day1 + 5*h, Price: 70},  // -30% outside any window: not a gap
		{Time: day1 + 9*h, Price: 80},  // last before window 1
		{Time: day1 + 16*h, Price: 88}, // first at window 1 end: +10%
		{Time: day1 + 29*h, Price: 90}, // last before window 2
		{Time: day1 + 52*h, Price: 72}, // first after window 2: -20%
	}
	g, ok := gap.Worst(ups, gap.AcrossPauses(windows))
	if !ok {
		t.Fatal("no gap")
	}
	if g.Before != 90 || g.After != 72 || g.Percent > -19.9 || g.Percent < -20.1 {
		t.Fatalf("gap %+v", g)
	}
	if g.Date != "2026-09-03" {
		t.Fatalf("date %q", g.Date)
	}
}

func TestPauseWindowEndIsInclusiveForTheNextUpdateAndStartIsExclusiveForTheLast(t *testing.T) {
	w := gap.AcrossPauses([][2]time.Time{{at(day1 + 10*h), at(day1 + 16*h)}})
	// the update at the start itself is not "before" the window
	if w(gap.Update{Time: day1 + 10*h}, gap.Update{Time: day1 + 16*h}) {
		t.Fatal("update at window start counted as before it")
	}
	// the update one second before the end is still inside the pause
	if w(gap.Update{Time: day1 + 9*h}, gap.Update{Time: day1 + 16*h - 1}) {
		t.Fatal("update inside the window counted as after it")
	}
	if !w(gap.Update{Time: day1 + 10*h - 1}, gap.Update{Time: day1 + 16*h}) {
		t.Fatal("step across the window not counted")
	}
}

func TestWorstRiseKeepsItsSign(t *testing.T) {
	ups := []gap.Update{{Time: day1 + 9*h, Price: 50}, {Time: day1 + 17*h, Price: 60}}
	g, ok := gap.Worst(ups, gap.AcrossPauses(windows))
	if !ok || g.Percent < 19.9 || g.Percent > 20.1 {
		t.Fatalf("gap %+v ok %v", g, ok)
	}
}

func TestWorstNoWindowCrossedGivesNoGap(t *testing.T) {
	ups := []gap.Update{{Time: day1, Price: 50}, {Time: day1 + 1*h, Price: 60}}
	if _, ok := gap.Worst(ups, gap.AcrossPauses(windows)); ok {
		t.Fatal("expected no gap")
	}
	if _, ok := gap.Worst(nil, gap.AcrossPauses(windows)); ok {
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

func TestWorstFallIgnoresRisesAndNeedsARealFall(t *testing.T) {
	ups := []gap.Update{
		{Time: day1 + 9*h, Price: 50}, {Time: day1 + 17*h, Price: 60}, // +20% across window 1
		{Time: day1 + 29*h, Price: 60}, {Time: day1 + 52*h, Price: 57}, // -5% across window 2
	}
	g, ok := gap.WorstFall(ups, gap.AcrossPauses(windows))
	if !ok || g.Before != 60 || g.After != 57 || g.Percent > -4.9 || g.Percent < -5.1 {
		t.Fatalf("fall %+v ok %v", g, ok)
	}
	worst, _ := gap.Worst(ups, gap.AcrossPauses(windows))
	if worst.Percent < 19.9 {
		t.Fatalf("worst should be the rise: %+v", worst)
	}
	rise := []gap.Update{{Time: day1 + 9*h, Price: 50}, {Time: day1 + 17*h, Price: 60}}
	if _, ok := gap.WorstFall(rise, gap.AcrossPauses(windows)); ok {
		t.Fatal("a rise counted as a fall")
	}
}

func TestWorstSeesAPauseEvenWhenAnUpdateIsStampedInsideTheWindow(t *testing.T) {
	// Window 1 is day1+10h to day1+16h. An update exactly at the window start, and one inside it, must not hide the pause.
	atStart := []gap.Update{{Time: day1 + 9*h, Price: 100}, {Time: day1 + 10*h, Price: 100}, {Time: day1 + 16*h, Price: 90}}
	g, ok := gap.Worst(atStart, gap.AcrossPauses(windows))
	if !ok || g.Before != 100 || g.After != 90 || g.Percent > -9.9 || g.Percent < -10.1 {
		t.Fatalf("update at the window start: %+v ok %v", g, ok)
	}
	inside := []gap.Update{{Time: day1 + 9*h, Price: 100}, {Time: day1 + 12*h, Price: 97}, {Time: day1 + 17*h, Price: 85}}
	g, ok = gap.Worst(inside, gap.AcrossPauses(windows))
	if !ok || g.Before != 100 || g.After != 85 || g.Percent > -14.9 || g.Percent < -15.1 {
		t.Fatalf("update inside the window: %+v ok %v", g, ok)
	}
}

func TestWorstSkipsAWindowWithNoUpdateOnOneSide(t *testing.T) {
	onlyAfter := []gap.Update{{Time: day1 + 17*h, Price: 85}}
	if _, ok := gap.Worst(onlyAfter, gap.AcrossPauses(windows)); ok {
		t.Fatal("a window with no update before it gave a gap")
	}
	onlyBefore := []gap.Update{{Time: day1 + 9*h, Price: 85}, {Time: day1 + 12*h, Price: 80}}
	if _, ok := gap.Worst(onlyBefore, gap.AcrossPauses(windows)); ok {
		t.Fatal("a window with no update after it gave a gap")
	}
}
