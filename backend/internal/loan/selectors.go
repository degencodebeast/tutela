package loan

import (
	"encoding/hex"

	"github.com/ethereum/go-ethereum/accounts/abi"
)

// SelectorNames maps each 4-byte selector (as 0x text) of the functions this package reads, in the guard's ABI too, to its name. The local load check (a stub node)
// uses it to answer the server's reads.
func SelectorNames(guardABI abi.ABI) map[string]string {
	out := map[string]string{}
	for _, a := range []abi.ABI{guardABI, SpokeABI, positionsABI, guardReadABI} {
		for name, m := range a.Methods {
			out["0x"+hex.EncodeToString(m.ID)] = name
		}
	}
	return out
}
