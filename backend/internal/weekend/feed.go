package weekend

import (
	"context"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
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

// FeedPrices reads each feed. A feed with the wrong description, a failed read or an answer that is not positive
// is left out, so the stock shows "no weekend estimate for this stock" and never a wrong price.
func FeedPrices(ctx context.Context, c Caller) map[string]*big.Rat {
	out := map[string]*big.Rat{}
	for sym, feed := range Feeds {
		if price, ok := readFeed(ctx, c, feed); ok {
			out[sym] = price
		}
	}
	return out
}

func readFeed(ctx context.Context, c Caller, feed Feed) (*big.Rat, bool) {
	desc, err := callFeed(ctx, c, feed.Address, "description")
	if err != nil || len(desc) != 1 || desc[0] != feed.Description {
		return nil, false
	}
	dec, err := callFeed(ctx, c, feed.Address, "decimals")
	if err != nil || len(dec) != 1 {
		return nil, false
	}
	decimals, ok := dec[0].(uint8)
	if !ok {
		return nil, false
	}
	round, err := callFeed(ctx, c, feed.Address, "latestRoundData")
	if err != nil || len(round) < 2 {
		return nil, false
	}
	answer, ok := round[1].(*big.Int)
	if !ok || answer.Sign() <= 0 {
		return nil, false
	}
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
	return new(big.Rat).SetFrac(answer, scale), true
}

func callFeed(ctx context.Context, c Caller, to common.Address, method string) ([]any, error) {
	data, err := feedABI.Pack(method)
	if err != nil {
		return nil, err
	}
	out, err := c.CallContract(ctx, ethereum.CallMsg{To: &to, Data: data}, nil)
	if err != nil {
		return nil, err
	}
	return feedABI.Unpack(method, out)
}
