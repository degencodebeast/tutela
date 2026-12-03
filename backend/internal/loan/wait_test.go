package loan

import (
	"math/big"
	"testing"
)

// A refusal that is a normal wait is read into its kind and the time the guard can act again.
func TestParseWait_inCooldown_givesTheCooldownEnd(t *testing.T) {
	kind, endsAt, ok := parseWait("InCooldown(1795651425)")
	if !ok || kind != WaitCooldown || endsAt != 1795651425 {
		t.Errorf("kind %q endsAt %d ok %v", kind, endsAt, ok)
	}
}

// The decoder writes named arguments: InCooldown(endsAt=...). This was the form on the fork.
func TestParseWait_inCooldownWithNamedArgument_givesTheCooldownEnd(t *testing.T) {
	kind, endsAt, ok := parseWait("InCooldown(endsAt=1795651294)")
	if !ok || kind != WaitCooldown || endsAt != 1795651294 {
		t.Errorf("kind %q endsAt %d ok %v", kind, endsAt, ok)
	}
}

func TestParseWait_windowBudgetUsed_isTheWindowKind(t *testing.T) {
	kind, _, ok := parseWait("WindowBudgetUsed(5000000, 217916000000, 217916000000)")
	if !ok || kind != WaitWindow {
		t.Errorf("kind %q ok %v", kind, ok)
	}
}

func TestParseWait_otherRefusals_areNoWait(t *testing.T) {
	for _, reason := range []string{"", "FeeAtCeiling(5, 25000)", "HealthAboveTrigger(1, 2)", "RuleOff()", "InCooldown(abc)"} {
		if _, _, ok := parseWait(reason); ok {
			t.Errorf("%q counted as a wait", reason)
		}
	}
}

// The window wait: the window ends BUDGET_WINDOW after it started; the budget left under the minimum repay means the
// guard waits for the next window.
func TestWindowEnd_isTheStartPlusTheWindow(t *testing.T) {
	if got := windowEnd(big.NewInt(1000), big.NewInt(120)); got != 1120 {
		t.Errorf("window end %d, want 1120", got)
	}
}
