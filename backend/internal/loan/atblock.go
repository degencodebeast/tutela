package loan

import (
	"context"
	"math/big"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
)

// chain is what the reader asks of a node. An ethclient.Client is one; atBlock is one that asks every read at one block.
type chain interface {
	ethereum.ContractCaller
	ethereum.LogFilterer
	HeaderByNumber(ctx context.Context, number *big.Int) (*types.Header, error)
	BlockNumber(ctx context.Context) (uint64, error)
	TransactionReceipt(ctx context.Context, hash common.Hash) (*types.Receipt, error)
}

// atBlock asks every call at one block, the head it was made with: "now" for each read is that block, never a later one. The node's batching still
// sends the calls of one block together, as one aggregate3 at that block.
type atBlock struct {
	chain
	head *types.Header
}

func (a atBlock) CallContract(ctx context.Context, msg ethereum.CallMsg, number *big.Int) ([]byte, error) {
	if number == nil {
		number = a.head.Number
	}
	return a.chain.CallContract(ctx, msg, number)
}

func (a atBlock) HeaderByNumber(ctx context.Context, number *big.Int) (*types.Header, error) {
	if number == nil || number.Cmp(a.head.Number) == 0 {
		return a.head, nil
	}
	return a.chain.HeaderByNumber(ctx, number)
}

func (a atBlock) BlockNumber(context.Context) (uint64, error) { return a.head.Number.Uint64(), nil }

// atHead is this reader with every read at the node's head now: one read of the head, then each call asks at that block.
func (r *Reader) atHead(ctx context.Context) (*Reader, error) {
	head, err := r.eth.HeaderByNumber(ctx, nil)
	if err != nil {
		return nil, err
	}
	at := *r
	at.eth = atBlock{chain: r.eth, head: head}
	return &at, nil
}
