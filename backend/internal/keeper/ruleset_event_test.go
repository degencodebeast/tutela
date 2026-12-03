package keeper

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// The keeper reads RuleSet(borrower, guardedStock, trigger, target). Both setup (the page's path) and setRule (the fork
// arming path) emit that same event, and the borrower is its first indexed topic.
func TestRuleSetEvent_isEmittedBySetupAndSetRule_withTheSameArguments(t *testing.T) {
	cfg := stubConfig(t)
	ev, ok := cfg.GuardABI.Events["RuleSet"]
	if !ok || len(ev.Inputs) != 4 || !ev.Inputs[0].Indexed || ev.Inputs[0].Name != "borrower" {
		t.Fatalf("RuleSet event %+v", ev)
	}
	src, err := os.ReadFile(filepath.Join("..", "..", "..", "contracts", "src", "TutelaGuard.sol"))
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	for _, fn := range []string{"function setup(", "function setRule("} {
		i := strings.Index(text, fn)
		if i < 0 {
			t.Fatalf("%s not found", fn)
		}
		body := text[i:]
		if j := strings.Index(body[1:], "\n    function "); j > 0 {
			body = body[:j]
		}
		if !regexp.MustCompile(`emit RuleSet\(msg\.sender, (stock|rule\.guardedStock), trigger, target\);`).MatchString(body) {
			t.Errorf("%s does not emit RuleSet(msg.sender, stock, trigger, target)", fn)
		}
	}
}
