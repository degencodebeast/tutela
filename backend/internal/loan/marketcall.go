package loan

import (
	"encoding/hex"
	"strings"
	"sync"
)

var (
	marketOnce      sync.Once
	marketSelectors map[string]bool
)

// marketSet is the reads that are the same for every borrower and move with the market: Aave's price of a reserve, a price feed's latest round and a
// pool's fee. Only these may be kept for a moment (see package nodeguard). A read about one borrower, the 1.40 check and every pre-send check are not here.
func marketSet() map[string]bool {
	marketOnce.Do(func() {
		marketSelectors = map[string]bool{}
		if m, ok := positionsABI.Methods["getReservePrice"]; ok {
			marketSelectors["0x"+hex.EncodeToString(m.ID)] = true
		}
		for _, name := range []string{"latestRoundData", "fee"} {
			if m, ok := guardReadABI.Methods[name]; ok {
				marketSelectors["0x"+hex.EncodeToString(m.ID)] = true
			}
		}
	})
	return marketSelectors
}

// IsMarketCall says whether an eth_call (the target and the call data as hex text) is a market read.
func IsMarketCall(_ string, input string) bool {
	input = strings.ToLower(input)
	if len(input) < 10 {
		return false
	}
	return marketSet()[input[:10]]
}
