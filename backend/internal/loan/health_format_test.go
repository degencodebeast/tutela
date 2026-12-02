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
