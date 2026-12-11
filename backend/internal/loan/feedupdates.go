package loan

import (
	"context"
	"fmt"
	"math/big"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/rpcerr"
)

// StockFeedUpdates reads, for each stock symbol, the updatedAt of the feed the spoke's oracle uses for that reserve
// (getReserveSource, then latestRoundData), the same read as CollateralChecks.check. Any failed read or unknown symbol
// is an error: the caller then knows nothing about the feeds. Three node calls for any number of symbols: the oracle,
// one batch of sources, one batch of rounds (ReadAll).
func (r *Reader) StockFeedUpdates(ctx context.Context, symbols []string) (map[string]time.Time, error) {
	oracleOut, err := call(ctx, r.eth, r.cfg.Spoke, "ORACLE")
	if err != nil {
		return nil, fmt.Errorf("oracle: %w", rpcerr.Safe(err))
	}
	oracle := oracleOut[0].(common.Address)
	sources := make([]Read, len(symbols))
	for i, sym := range symbols {
		id := -1
		for rid, s := range reserveSymbols {
			if s == sym && rid != usdcReserve {
				id = rid
			}
		}
		if id < 0 {
			return nil, fmt.Errorf("no stock reserve for %q", sym)
		}
		sources[i] = Read{oracle, guardReadABI, "getReserveSource", []any{big.NewInt(int64(id))}}
	}
	srcAns, err := ReadAll(ctx, r.eth, sources)
	if err != nil {
		return nil, fmt.Errorf("feed source: %w", err)
	}
	rounds := make([]Read, len(symbols))
	for i, a := range srcAns {
		if a.Err != nil {
			return nil, fmt.Errorf("feed source: %w", a.Err)
		}
		rounds[i] = Read{a.Out[0].(common.Address), guardReadABI, "latestRoundData", nil}
	}
	roundAns, err := ReadAll(ctx, r.eth, rounds)
	if err != nil {
		return nil, fmt.Errorf("feed round: %w", err)
	}
	out := make(map[string]time.Time, len(symbols))
	for i, a := range roundAns {
		if a.Err != nil {
			return nil, fmt.Errorf("feed round: %w", a.Err)
		}
		out[symbols[i]] = time.Unix(a.Out[3].(*big.Int).Int64(), 0)
	}
	return out, nil
}
