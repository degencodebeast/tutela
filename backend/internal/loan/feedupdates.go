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
// is an error: the caller then knows nothing about the feeds.
func (r *Reader) StockFeedUpdates(ctx context.Context, symbols []string) (map[string]time.Time, error) {
	oracleOut, err := call(ctx, r.eth, r.cfg.Spoke, "ORACLE")
	if err != nil {
		return nil, fmt.Errorf("oracle: %w", rpcerr.Safe(err))
	}
	oracle := oracleOut[0].(common.Address)
	out := make(map[string]time.Time, len(symbols))
	for _, sym := range symbols {
		id := -1
		for rid, s := range reserveSymbols {
			if s == sym && rid != usdcReserve {
				id = rid
			}
		}
		if id < 0 {
			return nil, fmt.Errorf("no stock reserve for %q", sym)
		}
		srcOut, err := callABI(ctx, r.eth, guardReadABI, oracle, "getReserveSource", big.NewInt(int64(id)))
		if err != nil {
			return nil, fmt.Errorf("feed source: %w", rpcerr.Safe(err))
		}
		roundOut, err := callABI(ctx, r.eth, guardReadABI, srcOut[0].(common.Address), "latestRoundData")
		if err != nil {
			return nil, fmt.Errorf("feed round: %w", rpcerr.Safe(err))
		}
		out[sym] = time.Unix(roundOut[3].(*big.Int).Int64(), 0)
	}
	return out, nil
}
