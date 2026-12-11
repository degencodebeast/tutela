package loan

import (
	"testing"
	"time"
)

// The index margin and lag are sized in seconds of block time, from the measured rate: Base makes a block every 0.2 s (5 a second).
func TestHistoryTiming_isSizedInSecondsOfBlockTime(t *testing.T) {
	if BaseBlockTime != 200*time.Millisecond {
		t.Fatalf("block time %v", BaseBlockTime)
	}
	if got := time.Duration(int64(HistoryMargin)) * BaseBlockTime; got != 10*time.Second {
		t.Errorf("the margin is %v of block time, want 10 s (%d blocks)", got, HistoryMargin)
	}
	if got := time.Duration(int64(HistoryMaxLag)) * BaseBlockTime; got != 50*time.Second {
		t.Errorf("the lag is %v of block time, want 50 s (%d blocks)", got, HistoryMaxLag)
	}
	// The overlap that shows a reorg stays well inside what the margin leaves unread plus the lag.
	if HistoryOverlap > HistoryMargin+HistoryMaxLag {
		t.Errorf("overlap %d blocks is wider than the margin and the lag", HistoryOverlap)
	}
}
