package weekend

import (
	"context"
	"math/big"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// Feed is a Chainlink 24/7 price feed on Base. The description must match before its answer is used.
type Feed struct {
	Address     common.Address
	Description string
}

// Feeds are the three Chainlink 24/7 feeds (WEEKEND_FACTS, read on Base 2026-11-27), by stock symbol without the
// token suffix. The fallback exists only for these three.
var Feeds = map[string]Feed{
	"NVDA":  {common.HexToAddress("0x48D9731AF6cc55b879FE76a4Bd1A6c2C0bDaf944"), "Coinbase NVDA (24/7)"},
	"TSLA":  {common.HexToAddress("0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96"), "Coinbase TSLA (24/7)"},
	"GOOGL": {common.HexToAddress("0xdD9b9EC942477AA672a15adF91AC5089BD86cD85"), "Coinbase GOOGL (24/7)"},
}

// MaxFeedAge is the oldest Chainlink answer the page uses: the smaller of 3 times the largest gap between two updates
// of the three feeds and 25 hours. Two weeks of rounds with two weekends (FORK_FACTS, Weekend line) gave a largest gap
// of 86,420 s, so 3 times it is above 25 hours and the limit is 25 hours. A feed older than this gives "no weekend
// estimate for this stock". One setting, used only by feedFresh.
const MaxFeedAge = min(3*86_420*time.Second, 25*time.Hour)

// maxFutureSkew is how far ahead of the server clock a feed update may be before the answer is refused.
const maxFutureSkew = 5 * time.Minute

// feedFresh turns an update time into an age, and says whether the answer may be used.
func feedFresh(updatedAt, now time.Time) (time.Duration, bool) {
	age := now.Sub(updatedAt)
	if age < -maxFutureSkew || age > MaxFeedAge {
		return 0, false
	}
	return max(age, 0), true
}

const feedABIJSON = `[
 {"type":"function","name":"description","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"string"}]},
 {"type":"function","name":"decimals","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint8"}]},
 {"type":"function","name":"latestRoundData","stateMutability":"view","inputs":[],"outputs":[
  {"name":"roundId","type":"uint80"},{"name":"answer","type":"int256"},{"name":"startedAt","type":"uint256"},
  {"name":"updatedAt","type":"uint256"},{"name":"answeredInRound","type":"uint80"}]}]`

var feedABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(feedABIJSON))
	if err != nil {
		panic(err)
	}
	return a
}()

// Caller is the read side of an Ethereum client.
type Caller interface {
	CallContract(ctx context.Context, msg ethereum.CallMsg, block *big.Int) ([]byte, error)
}

// FeedPrices reads each feed. A feed with the wrong description, a failed read, an answer that is not positive or an
// answer older than MaxFeedAge at now is left out, so the stock shows "no weekend estimate for this stock" and never a
// wrong or old price. All the reads of the three feeds are one node call (loan.ReadAll); a failed batch leaves every
// feed out.
func FeedPrices(ctx context.Context, c Caller, now time.Time) map[string]Quote {
	out := map[string]Quote{}
	methods := []string{"description", "decimals", "latestRoundData"}
	syms := make([]string, 0, len(Feeds))
	var reads []loan.Read
	for sym, feed := range Feeds {
		syms = append(syms, sym)
		for _, m := range methods {
			reads = append(reads, loan.Read{To: feed.Address, ABI: feedABI, Method: m})
		}
	}
	answers, err := loan.ReadAll(ctx, c, reads)
	if err != nil {
		return out
	}
	for i, sym := range syms {
		a := answers[i*len(methods):]
		if q, ok := checkFeed(Feeds[sym], a[0], a[1], a[2], now); ok {
			out[sym] = q
		}
	}
	return out
}

// checkFeed turns one feed's three answers into a quote, checked as each read was checked one by one.
func checkFeed(feed Feed, descAns, decAns, roundAns loan.Answer, now time.Time) (Quote, bool) {
	desc, err := descAns.Out, descAns.Err
	if err != nil || len(desc) != 1 || desc[0] != feed.Description {
		return Quote{}, false
	}
	dec, err := decAns.Out, decAns.Err
	if err != nil || len(dec) != 1 {
		return Quote{}, false
	}
	decimals, ok := dec[0].(uint8)
	if !ok {
		return Quote{}, false
	}
	round, err := roundAns.Out, roundAns.Err
	if err != nil || len(round) < 4 {
		return Quote{}, false
	}
	answer, ok := round[1].(*big.Int)
	if !ok || answer.Sign() <= 0 {
		return Quote{}, false
	}
	updated, ok := round[3].(*big.Int)
	if !ok || !updated.IsInt64() {
		return Quote{}, false
	}
	age, fresh := feedFresh(time.Unix(updated.Int64(), 0), now)
	if !fresh {
		return Quote{}, false
	}
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
	return Quote{Price: new(big.Rat).SetFrac(answer, scale), Age: age}, true
}
