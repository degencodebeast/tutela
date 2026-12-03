package loan

import (
	"math/big"
	"testing"
)

// A refusal that is a normal wait is read into its kind and the time the guard can act again.
func TestParseWait_inCooldown_givesTheCooldownEnd(t *testing.T) {
	kind, endsAt, ok, err := parseWait("InCooldown(1795651425)")
	if err != nil || !ok || kind != WaitCooldown || endsAt != 1795651425 {
		t.Errorf("kind %q endsAt %d ok %v", kind, endsAt, ok)
	}
}

// The decoder writes named arguments: InCooldown(endsAt=...). This was the form on the fork.
func TestParseWait_inCooldownWithNamedArgument_givesTheCooldownEnd(t *testing.T) {
	kind, endsAt, ok, err := parseWait("InCooldown(endsAt=1795651294)")
	if err != nil || !ok || kind != WaitCooldown || endsAt != 1795651294 {
		t.Errorf("kind %q endsAt %d ok %v", kind, endsAt, ok)
	}
}

func TestParseWait_windowBudgetUsed_isTheWindowKind(t *testing.T) {
	kind, _, ok, err := parseWait("WindowBudgetUsed(5000000, 217916000000, 217916000000)")
	if err != nil || !ok || kind != WaitWindow {
		t.Errorf("kind %q ok %v", kind, ok)
	}
}

func TestParseWait_otherRefusals_areNoWait(t *testing.T) {
	for _, reason := range []string{"", "FeeAtCeiling(5, 25000)", "HealthAboveTrigger(1, 2)", "RuleOff()"} {
		if _, _, ok, err := parseWait(reason); ok || err != nil {
			t.Errorf("%q: ok %v err %v, want no wait and no error", reason, ok, err)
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

// A refusal that names the cooldown but carries a value that cannot be read is an error, never "no wait" (which the page
// would show as Guard on). The forms are the ones the gate probed.
func TestParseWait_malformedCooldown_isAnError(t *testing.T) {
	for _, reason := range []string{
		"InCooldown(endsAt=)", "InCooldown()", "InCooldown(endsAt=12x)", "InCooldown(endsAt=-5)",
		"InCooldown(endsAt=99999999999999999999999999)", "InCooldown(endsAt=5, extra=6)", "InCooldown(abc)", "InCooldown(5",
	} {
		if _, _, ok, err := parseWait(reason); ok || err == nil {
			t.Errorf("%q: ok %v err %v, want an error", reason, ok, err)
		}
	}
}
