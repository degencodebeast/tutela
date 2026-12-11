package loan

import (
	"encoding/hex"
	"strings"
	"testing"
)

func selectorOf(t *testing.T, name string) string {
	t.Helper()
	for _, a := range []interface{ lookup(string) (string, bool) }{abiLookup{}} {
		if s, ok := a.lookup(name); ok {
			return s
		}
	}
	t.Fatalf("no method %s", name)
	return ""
}

type abiLookup struct{}

func (abiLookup) lookup(name string) (string, bool) {
	if m, ok := positionsABI.Methods[name]; ok {
		return "0x" + hex.EncodeToString(m.ID), true
	}
	if m, ok := guardReadABI.Methods[name]; ok {
		return "0x" + hex.EncodeToString(m.ID), true
	}
	if m, ok := SpokeABI.Methods[name]; ok {
		return "0x" + hex.EncodeToString(m.ID), true
	}
	return "", false
}

// A market read is shared for a moment; a read about one borrower, the 1.40 check or a pre-send check never is.
func TestIsMarketCall_pricesAndPoolsOnly(t *testing.T) {
	for _, name := range []string{"getReservePrice", "latestRoundData", "fee"} {
		if !IsMarketCall("0xabc", selectorOf(t, name)+strings.Repeat("0", 64)) {
			t.Errorf("%s is a market read", name)
		}
	}
	for _, name := range []string{"getUserAccountData", "getUserSuppliedAssets", "getUserTotalDebt", "getUserPosition", "getUserReserveStatus", "ruleOf", "withdrawAllowance", "previewProtect", "getReserve", "getReserveCount"} {
		sel, ok := abiLookup{}.lookup(name)
		if !ok {
			continue // not in the ABIs this package reads: it is not a market read either way
		}
		if IsMarketCall("0xabc", sel+strings.Repeat("0", 64)) {
			t.Errorf("%s must never be kept", name)
		}
	}
	if IsMarketCall("0xabc", "0x") || IsMarketCall("0xabc", "") || IsMarketCall("0xabc", "0x12") {
		t.Error("a call with no selector is not a market read")
	}
}
