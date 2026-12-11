package loan

import (
	"math/big"
	"testing"
)

func TestFormatHealthFactorRoundsDown(t *testing.T) {
	cases := []struct {
		wad  string
		want string
	}{
		{"995000000000000000", "0.99"},
		{"1000000000000000000", "1.00"},
		{"1129999999999999999", "1.12"},
		{"1125000000000000000", "1.12"},
		{"1399999999999999999", "1.39"},
		{"1400000000000000000", "1.40"},
		{"0", "0.00"},
	}
	for _, c := range cases {
		wad, _ := new(big.Int).SetString(c.wad, 10)
		if got := FormatHealthFactor(wad); got != c.want {
			t.Errorf("FormatHealthFactor(%s) = %s, want %s", c.wad, got, c.want)
		}
	}
}

// Aave reports a position with no debt as type(uint256).max. Text for people reads "No debt"; the raw format stays for the JSON.
func TestHealthFactorTextNoDebt(t *testing.T) {
	max := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))
	if got := HealthFactorText(max); got != "No debt" {
		t.Errorf("HealthFactorText(max) = %s, want No debt", got)
	}
	from := new(big.Int).Lsh(big.NewInt(1), 255)
	if NoDebtFrom.Cmp(from) != 0 {
		t.Errorf("NoDebtFrom = %s, want 2^255", NoDebtFrom)
	}
	if got := HealthFactorText(from); got != "No debt" {
		t.Errorf("HealthFactorText(2^255) = %s, want No debt", got)
	}
	if got := HealthFactorText(big.NewInt(1_319_999_999_999_999_999)); got != "1.31" {
		t.Errorf("HealthFactorText(1.3199..) = %s, want 1.31", got)
	}
	if got := FormatHealthFactor(max); got != "115792089237316195423570985008687907853269984665640564039457.58" {
		t.Errorf("FormatHealthFactor(max) = %s: the raw format must not change", got)
	}
	if got := formatArg("healthFactor", max); got != "No debt" {
		t.Errorf("a refusal argument healthFactor=max reads %s, want No debt", got)
	}
}
