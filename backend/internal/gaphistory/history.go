package gaphistory

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/gap"
)

// Update is one AnswerUpdated event.
type Update struct {
	Time  int64
	Block uint64
	Index uint
	Price float64
}

// FetchUpdates reads every AnswerUpdated log of all feeds' aggregators from..to (both included) in ranges of at
// most rangeSize blocks, one eth_getLogs call per range for all aggregators. Any error stops the run: it is never
// retried here. A log from an address that no feed owns, or a malformed log, is an error.
func FetchUpdates(ctx context.Context, c Chain, feeds []Feed, from, to, rangeSize uint64) (map[string][]Update, error) {
	if rangeSize == 0 {
		return nil, errors.New("range size must be above zero")
	}
	owner := map[common.Address]*Feed{}
	var addrs []common.Address
	for i := range feeds {
		for _, a := range feeds[i].Aggregators {
			owner[a] = &feeds[i]
			addrs = append(addrs, a)
		}
	}
	out := map[string][]Update{}
	for start := from; start <= to; start += rangeSize {
		end := start + rangeSize - 1
		if end > to {
			end = to
		}
		logs, err := c.Logs(ctx, addrs, AnswerUpdated, start, end)
		if err != nil {
			return nil, fmt.Errorf("logs %d to %d: %w", start, end, err)
		}
		for _, l := range logs {
			f, ok := owner[l.Address]
			if !ok || len(l.Topics) < 3 || len(l.Data) != 32 {
				return nil, fmt.Errorf("unexpected log at block %d", l.BlockNumber)
			}
			answer := new(big.Int).SetBytes(l.Topics[1].Bytes())
			if l.Topics[1][0]&0x80 != 0 { // negative int256
				answer.Sub(answer, new(big.Int).Lsh(big.NewInt(1), 256))
			}
			price, _ := new(big.Float).Quo(new(big.Float).SetInt(answer), new(big.Float).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(f.Decimals)), nil))).Float64()
			out[f.Symbol] = append(out[f.Symbol], Update{Time: new(big.Int).SetBytes(l.Data).Int64(), Block: l.BlockNumber, Index: l.Index, Price: price})
		}
	}
	for _, ups := range out {
		sort.SliceStable(ups, func(a, b int) bool {
			if ups[a].Time != ups[b].Time {
				return ups[a].Time < ups[b].Time
			}
			if ups[a].Block != ups[b].Block {
				return ups[a].Block < ups[b].Block
			}
			return ups[a].Index < ups[b].Index
		})
	}
	return out, nil
}

// Params fixes one run.
type Params struct {
	Spoke     common.Address
	From, To  time.Time // the window: From included, To excluded
	RangeSize uint64
	Windows   func(from, to time.Time) ([][2]time.Time, error) // the feed pause windows (weekend.PauseWindows)
}

// Build reads the chain and returns the pinned result. The source chain is read at the window's last block.
func Build(ctx context.Context, c Chain, p Params) (gap.Result, error) {
	fromBlock, err := BlockAt(ctx, c, uint64(p.From.Unix()))
	if err != nil {
		return gap.Result{}, fmt.Errorf("start block: %w", err)
	}
	toFirst, err := BlockAt(ctx, c, uint64(p.To.Unix()))
	if err != nil {
		return gap.Result{}, fmt.Errorf("end block: %w", err)
	}
	toBlock := toFirst - 1 // the last block before To
	oracle, feeds, err := ReadFeeds(ctx, c, p.Spoke, toBlock)
	if err != nil {
		return gap.Result{}, err
	}
	if len(feeds) == 0 {
		return gap.Result{}, errors.New("no stock feeds found")
	}
	ups, err := FetchUpdates(ctx, c, feeds, fromBlock, toBlock, p.RangeSize)
	if err != nil {
		return gap.Result{}, err
	}
	windows, err := p.Windows(p.From, p.To)
	if err != nil {
		return gap.Result{}, err
	}
	rule := gap.AcrossPauses(windows)
	res := gap.Result{
		Window: gap.ResultWindow{
			From: p.From.UTC().Format(time.RFC3339), To: p.To.UTC().Format(time.RFC3339), FromBlock: fromBlock, ToBlock: toBlock,
			Text: fmt.Sprintf("Chainlink feed data on Base, %s to %s", p.From.UTC().Format("Jan 2"), p.To.UTC().Format("Jan 2, 2006")),
		},
		Source: gap.ResultSource{
			Spoke: p.Spoke.Hex(), Oracle: oracle.Hex(),
			Note: "Aave reads each stock price straight from a Chainlink proxy (no cap or adapter); updates are the AnswerUpdated events of the proxy's aggregators",
		},
	}
	var largest, largestFall float64
	for _, f := range feeds {
		list := ups[f.Symbol]
		if len(list) == 0 {
			return gap.Result{}, fmt.Errorf("no updates for %s in the window", f.Symbol)
		}
		var gu []gap.Update
		var last gap.Update
		for _, u := range list {
			if u.Time < p.From.Unix() || u.Time >= p.To.Unix() {
				continue
			}
			// Same time twice: keep the later event.
			if len(gu) > 0 && last.Time == u.Time {
				gu[len(gu)-1] = gap.Update{Time: u.Time, Price: u.Price}
			} else {
				gu = append(gu, gap.Update{Time: u.Time, Price: u.Price})
			}
			last = gu[len(gu)-1]
		}
		if len(gu) == 0 {
			return gap.Result{}, fmt.Errorf("no updates for %s inside the window", f.Symbol)
		}
		g, ok := gap.Worst(gu, rule)
		if !ok {
			return gap.Result{}, fmt.Errorf("no gap across a pause window for %s", f.Symbol)
		}
		aggs := make([]string, len(f.Aggregators))
		for i, a := range f.Aggregators {
			aggs[i] = a.Hex()
		}
		rs := gap.ResultStock{
			Symbol: f.Symbol, Reserve: f.Reserve, Proxy: f.Proxy.Hex(), Aggregators: aggs,
			HistoryFrom: time.Unix(gu[0].Time, 0).UTC().Format("2006-01-02"), Updates: len(gu),
			Percent: strconv.FormatFloat(g.Percent, 'f', 2, 64), Date: g.Date,
			Before: strconv.FormatFloat(g.Before, 'f', 2, 64), After: strconv.FormatFloat(g.After, 'f', 2, 64),
		}
		if fall, ok := gap.WorstFall(gu, rule); ok {
			rs.FallPercent, rs.FallDate = strconv.FormatFloat(fall.Percent, 'f', 2, 64), fall.Date
			if fall.Percent < largestFall {
				largestFall = fall.Percent
				res.LargestFall = gap.ResultLargest{Symbol: f.Symbol, Percent: rs.FallPercent, Date: fall.Date}
			}
		}
		res.Stocks = append(res.Stocks, rs)
		if abs(g.Percent) > abs(largest) {
			largest = g.Percent
			res.Largest = gap.ResultLargest{Symbol: f.Symbol, Percent: rs.Percent, Date: g.Date}
		}
	}
	return res, nil
}

func abs(x float64) float64 {
	if x < 0 {
		return -x
	}
	return x
}
