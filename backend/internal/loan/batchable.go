package loan

import (
	"encoding/hex"
	"strings"

	"github.com/ethereum/go-ethereum/accounts/abi"
)

// NewBatchable says which eth_calls may join a Multicall3 batch (package nodeguard): the plain reads of the spoke, the oracle, the price feeds, the pools and the
// guard, found by their selectors in the ABIs this package reads. A call is a plain read when it is a view or pure function that does not depend on who asks.
// previewProtect (the guard's own simulation of a protect) is never batched. A selector that is in no ABI is never batched.
func NewBatchable(guardABI abi.ABI) func(to, input string) bool {
	set := map[string]bool{}
	for _, a := range []abi.ABI{guardABI, SpokeABI, positionsABI, guardReadABI} {
		for name, m := range a.Methods {
			if (m.StateMutability == "view" || m.StateMutability == "pure") && name != "previewProtect" && !strings.HasPrefix(name, "simulate") {
				set["0x"+hex.EncodeToString(m.ID)] = true
			}
		}
	}
	return func(_ string, input string) bool {
		input = strings.ToLower(input)
		return len(input) >= 10 && set[input[:10]]
	}
}
