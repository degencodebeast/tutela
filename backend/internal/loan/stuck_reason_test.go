package loan

import "testing"

// After any protect, the guard refuses the next one for the rest of the short window (the volume budget), and
// for 15 minutes after a protect that reached the target. Both are waits, not a stuck protect.
func TestStuckReason_windowBudgetUsed_isNotStuck(t *testing.T) {
	if got := stuckReason("WindowBudgetUsed(5000000, 217916000000, 217916000000)"); got != "" {
		t.Errorf("stuckReason = %q, want \"\" (a wait for the next window)", got)
	}
}

func TestStuckReason_inCooldown_isNotStuck(t *testing.T) {
	if got := stuckReason("InCooldown(1795651425)"); got != "" {
		t.Errorf("stuckReason = %q, want \"\" (a wait for the cooldown to end)", got)
	}
}

func TestStuckReason_marketCause_isKept(t *testing.T) {
	const reason = "FeeAtCeiling(5, 25000)"
	if got := stuckReason(reason); got != reason {
		t.Errorf("stuckReason = %q, want %q", got, reason)
	}
}
