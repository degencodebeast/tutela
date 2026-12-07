package main

import (
	"math/big"
	"testing"
)

func n(s string) *big.Int { v, _ := new(big.Int).SetString(s, 10); return v }

// The pool's price is the truth the rehearsal starts from. When the pool trades under the oracle (a rally the pool has not
// followed), the helper moves the oracle down to the pool: moving the pool up needs USDC the fork helper does not hold.
func TestOracleAtPool_priceInOracleUnits(t *testing.T) {
	// 149.50 USDC per stock (18 decimals), USDC at 1.0001 (8 decimals) -> stock at 149.51495 (8 decimals).
	got := oracleAtPool(n("149500000000000000000"), n("100010000"))
	if want := n("14951495000"); got.Cmp(want) != 0 {
		t.Fatalf("oracle %s, want %s", got, want)
	}
}

func TestPoolUnderOracle_onlyWhenThePoolPriceIsLower(t *testing.T) {
	usdc := n("100000000")     // 1.00
	oracle := n("15000000000") // 150.00
	if !poolUnderOracle(n("149000000000000000000"), oracle, usdc) {
		t.Fatal("149 under 150 was not seen")
	}
	if poolUnderOracle(n("150000000000000000000"), oracle, usdc) || poolUnderOracle(n("151000000000000000000"), oracle, usdc) {
		t.Fatal("a pool at or over the oracle was called under it")
	}
}
