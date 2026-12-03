package loan

import (
	"context"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/rpcerr"
)

// SimResult is one simulated call. OK means it would succeed. Otherwise Reason is the decoded revert, Name its error
// name ("" for an empty-data revert, "unknown" for an error the ABI does not have), and Empty says the revert carried
// no error data. Guard refusals always carry a custom error, so an empty revert is a read failure, never a refusal.
type SimResult struct {
	OK     bool
	Reason string
	Name   string
	Empty  bool
	// Output is the return data of a call that would succeed.
	Output []byte
}

// SimulateCall runs input against `to` as an eth_call from `from`. An error means the chain could not be read.
// guardABI may be nil when only the Empty flag is needed; custom errors then decode as unknown.
func SimulateCall(ctx context.Context, eth *ethclient.Client, guardABI *abi.ABI, from, to common.Address, input []byte) (SimResult, error) {
	out, err := eth.CallContract(ctx, ethereum.CallMsg{From: from, To: &to, Data: input}, nil)
	if err == nil {
		return SimResult{OK: true, Output: out}, nil
	}
	if !isRevert(err) {
		return SimResult{}, rpcerr.Safe(err)
	}
	var a abi.ABI
	if guardABI != nil {
		a = *guardABI
	}
	reason := revertReason(a, err)
	return SimResult{Reason: reason, Name: RevertName(reason), Empty: reason == emptyRevert}, nil
}

const emptyRevert = "reverted without a reason"

// RevertName is the error name inside a decoded reason: "InCooldown" for "InCooldown(endsAt=1)", "" for an
// empty-data revert, "unknown" for an error the ABI does not know.
func RevertName(reason string) string {
	switch {
	case reason == emptyRevert:
		return ""
	case strings.HasPrefix(reason, "reverted with unknown error"):
		return "unknown"
	}
	if i := strings.IndexByte(reason, '('); i > 0 {
		return reason[:i]
	}
	return "Error"
}
