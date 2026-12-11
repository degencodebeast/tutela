package loan

import (
	"context"
	"errors"
	"fmt"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/rpcerr"
)

var multicallABI = mustABI(`[{"type":"function","name":"aggregate3","stateMutability":"payable",
 "inputs":[{"name":"calls","type":"tuple[]","components":[{"name":"target","type":"address"},{"name":"allowFailure","type":"bool"},{"name":"callData","type":"bytes"}]}],
 "outputs":[{"name":"returnData","type":"tuple[]","components":[{"name":"success","type":"bool"},{"name":"returnData","type":"bytes"}]}]}]`)

var multicall3 = common.HexToAddress(nodeguard.Multicall3)

// Read is one view call of a ReadAll batch.
type Read struct {
	To     common.Address
	ABI    abi.ABI
	Method string
	Args   []any
}

// Answer is the result of one Read: its outputs, or its own error.
type Answer struct {
	Out []any
	Err error
}

type call3 struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}

type result3 struct {
	Success    bool
	ReturnData []byte
}

// errReverted is the error of one read of a batch that reverted.
var errReverted = errors.New("execution reverted")

// ReadAll makes the reads as ONE eth_call to Multicall3's aggregate3: one node request, one block, one pacer slot. Each read may fail on
// its own (allowFailure), so every Answer has its outputs or its error; the caller checks each answer it uses, and a needed answer that
// failed fails the caller's read. The error is set when the batch itself failed: then no answer is known. No reads: no call.
func ReadAll(ctx context.Context, c ethereum.ContractCaller, reads []Read) ([]Answer, error) {
	if len(reads) == 0 {
		return nil, nil
	}
	calls := make([]call3, len(reads))
	for i, r := range reads {
		data, err := r.ABI.Pack(r.Method, r.Args...)
		if err != nil {
			return nil, fmt.Errorf("pack %s: %w", r.Method, err)
		}
		calls[i] = call3{Target: r.To, AllowFailure: true, CallData: data}
	}
	input, err := multicallABI.Pack("aggregate3", calls)
	if err != nil {
		return nil, err
	}
	raw, err := c.CallContract(ctx, ethereum.CallMsg{To: &multicall3, Data: input}, nil)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	vals, err := multicallABI.Unpack("aggregate3", raw)
	if err != nil || len(vals) != 1 {
		return nil, errors.New("multicall answer has the wrong shape")
	}
	results := *abi.ConvertType(vals[0], new([]result3)).(*[]result3)
	if len(results) != len(reads) {
		return nil, errors.New("multicall answered the wrong number of results")
	}
	out := make([]Answer, len(reads))
	for i, res := range results {
		if !res.Success {
			out[i].Err = fmt.Errorf("%s: %w", reads[i].Method, errReverted)
			continue
		}
		out[i].Out, out[i].Err = reads[i].ABI.Unpack(reads[i].Method, res.ReturnData) // empty data for a method with outputs is an error
	}
	return out, nil
}
