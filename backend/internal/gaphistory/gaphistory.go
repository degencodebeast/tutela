// Package gaphistory rebuilds the worst overnight gap per stock from public Base chain data: the price source
// each stock reserve reads on the Aave spoke, followed to its Chainlink proxy and every aggregator of the proxy,
// then the AnswerUpdated logs of those aggregators. It only reads. It never walks rounds, because a phase change
// breaks a round walk.
package gaphistory

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strings"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"
)

// Chain is the read-only view of the node that this package needs.
type Chain interface {
	Latest(ctx context.Context) (uint64, error)
	BlockTime(ctx context.Context, number uint64) (uint64, error)
	Call(ctx context.Context, to common.Address, data []byte, block uint64) ([]byte, error)
	Logs(ctx context.Context, addrs []common.Address, topic common.Hash, from, to uint64) ([]types.Log, error)
}

// AnswerUpdated is the event of every Chainlink aggregator: current and roundId are indexed, updatedAt is data.
var AnswerUpdated = crypto.Keccak256Hash([]byte("AnswerUpdated(int256,uint256,uint256)"))

const stockPrefix = "Coinbase "

// BlockAt returns the first block whose time is at or after ts. It fails when no block is that late.
func BlockAt(ctx context.Context, c Chain, ts uint64) (uint64, error) {
	hi, err := c.Latest(ctx)
	if err != nil {
		return 0, err
	}
	top, err := c.BlockTime(ctx, hi)
	if err != nil {
		return 0, err
	}
	if top < ts {
		return 0, errors.New("the timestamp is after the latest block")
	}
	lo := uint64(1)
	for lo < hi {
		mid := lo + (hi-lo)/2
		t, err := c.BlockTime(ctx, mid)
		if err != nil {
			return 0, err
		}
		if t >= ts {
			hi = mid
		} else {
			lo = mid + 1
		}
	}
	return lo, nil
}

// Feed is one stock's price source: the proxy the oracle reads and every aggregator behind it.
type Feed struct {
	Reserve     int
	Symbol      string
	Description string
	Proxy       common.Address
	Decimals    uint8
	Aggregators []common.Address
}

type caller struct {
	ctx   context.Context
	c     Chain
	block uint64
	err   error
}

// call runs one read. sig is "name(inputTypes)(outputTypes)", for example "phaseAggregators(uint16)(address)".
// After a failure every later call returns nil at once and k.err holds the first error.
func (k *caller) call(to common.Address, sig string, args ...any) []any {
	if k.err != nil {
		return nil
	}
	open := strings.Index(sig, "(")
	mid := strings.Index(sig, ")(")
	name, inList, outList := sig[:open], sig[open:mid+1], sig[mid+1:]
	in, err := argsOf(inList)
	if err != nil {
		k.err = err
		return nil
	}
	out, err := argsOf(outList)
	if err != nil {
		k.err = err
		return nil
	}
	packed, err := in.Pack(args...)
	if err != nil {
		k.err = err
		return nil
	}
	data := append(crypto.Keccak256([]byte(name + inList))[:4], packed...)
	raw, err := k.c.Call(k.ctx, to, data, k.block)
	if err != nil {
		k.err = fmt.Errorf("%s on %s: %w", name, to.Hex(), err)
		return nil
	}
	vals, err := out.Unpack(raw)
	if err != nil || len(vals) == 0 {
		k.err = fmt.Errorf("%s on %s: unreadable answer", name, to.Hex())
		return nil
	}
	return vals
}

func (k *caller) addr(to common.Address, sig string, args ...any) (a common.Address) {
	if v := k.call(to, sig, args...); v != nil {
		a = v[0].(common.Address)
	}
	return a
}

func (k *caller) text(to common.Address, sig string) (s string) {
	if v := k.call(to, sig); v != nil {
		s = v[0].(string)
	}
	return s
}

func (k *caller) num(to common.Address, sig string) (n int) {
	if v := k.call(to, sig); v != nil {
		switch x := v[0].(type) {
		case *big.Int:
			n = int(x.Int64())
		case uint8:
			n = int(x)
		case uint16:
			n = int(x)
		}
	}
	return n
}

func argsOf(list string) (abi.Arguments, error) {
	list = strings.TrimSuffix(strings.TrimPrefix(list, "("), ")")
	var out abi.Arguments
	if list == "" {
		return out, nil
	}
	for _, name := range strings.Split(list, ",") {
		t, err := abi.NewType(strings.TrimSpace(name), "", nil)
		if err != nil {
			return nil, err
		}
		out = append(out, abi.Argument{Type: t})
	}
	return out, nil
}

// ReadFeeds follows the spoke's oracle to the price source of each reserve at block. A reserve whose source is
// not a "Coinbase <SYMBOL>" feed (the capped USDC price) is skipped. A stock source that is not a Chainlink proxy
// with phase aggregators (a wrapper or adapter) stops the run: the caller then names which price the page shows.
func ReadFeeds(ctx context.Context, c Chain, spoke common.Address, block uint64) (oracle common.Address, feeds []Feed, err error) {
	k := &caller{ctx: ctx, c: c, block: block}
	oracle = k.addr(spoke, "ORACLE()(address)")
	n := k.num(spoke, "getReserveCount()(uint256)")
	for i := 0; i < n && k.err == nil; i++ {
		proxy := k.addr(oracle, "getReserveSource(uint256)(address)", big.NewInt(int64(i)))
		desc := k.text(proxy, "description()(string)")
		if k.err != nil || !strings.HasPrefix(desc, stockPrefix) {
			continue
		}
		f := Feed{Reserve: i, Symbol: strings.TrimPrefix(desc, stockPrefix), Description: desc, Proxy: proxy}
		f.Decimals = uint8(k.num(proxy, "decimals()(uint8)"))
		phases := k.num(proxy, "phaseId()(uint16)")
		if k.err != nil {
			return oracle, nil, fmt.Errorf("reserve %d (%s) is not a Chainlink proxy: %w", i, desc, k.err)
		}
		for p := 1; p <= phases; p++ {
			if a := k.addr(proxy, "phaseAggregators(uint16)(address)", uint16(p)); a != (common.Address{}) {
				f.Aggregators = append(f.Aggregators, a)
			}
		}
		feeds = append(feeds, f)
	}
	if k.err != nil {
		return oracle, nil, k.err
	}
	sort.Slice(feeds, func(a, b int) bool { return feeds[a].Symbol < feeds[b].Symbol })
	return oracle, feeds, nil
}
