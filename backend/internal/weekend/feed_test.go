package weekend

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
)

// fakeChain answers feed calls from a table keyed by feed address.
type fakeChain struct {
	desc     map[common.Address]string
	decimals uint8
	answer   map[common.Address]*big.Int
	fail     map[common.Address]bool
}

func (f fakeChain) CallContract(_ context.Context, msg ethereum.CallMsg, _ *big.Int) ([]byte, error) {
	to := *msg.To
	if f.fail[to] {
		return nil, errors.New("rpc down")
	}
	switch string(msg.Data[:4]) {
	case string(feedABI.Methods["description"].ID):
		return feedABI.Methods["description"].Outputs.Pack(f.desc[to])
	case string(feedABI.Methods["decimals"].ID):
		return feedABI.Methods["decimals"].Outputs.Pack(f.decimals)
	case string(feedABI.Methods["latestRoundData"].ID):
		ans := f.answer[to]
		if ans == nil {
			ans = new(big.Int)
		}
		return feedABI.Methods["latestRoundData"].Outputs.Pack(big.NewInt(7), ans, big.NewInt(1), big.NewInt(2), big.NewInt(7))
	}
	return nil, errors.New("unknown call")
}

func goodChain() fakeChain {
	f := fakeChain{desc: map[common.Address]string{}, decimals: 8, answer: map[common.Address]*big.Int{}, fail: map[common.Address]bool{}}
	for sym, feed := range Feeds {
		f.desc[feed.Address] = feed.Description
		_ = sym
	}
	f.answer[Feeds["NVDA"].Address] = big.NewInt(15_626_000_000)
	f.answer[Feeds["TSLA"].Address] = big.NewInt(42_239_000_000)
	f.answer[Feeds["GOOGL"].Address] = big.NewInt(29_699_000_000)
	return f
}

func TestFeedPrices_readsThreeFeedsWithTheirOwnDecimals(t *testing.T) {
	prices := FeedPrices(context.Background(), goodChain())
	for sym, want := range map[string]string{"NVDA": "156.26", "TSLA": "422.39", "GOOGL": "296.99"} {
		if got := prices[sym]; got == nil || got.FloatString(2) != want {
			t.Errorf("%s = %v, want %s", sym, got, want)
		}
	}
	chain := goodChain()
	chain.decimals = 6
	if got := FeedPrices(context.Background(), chain)["NVDA"]; got == nil || got.FloatString(0) != "15626" {
		t.Errorf("decimals not read from the feed: %v", got)
	}
}

func TestFeedPrices_leavesOutAFeedThatIsWrongOrFailed(t *testing.T) {
	chain := goodChain()
	chain.desc[Feeds["NVDA"].Address] = "Some other feed"
	chain.answer[Feeds["TSLA"].Address] = big.NewInt(0)
	chain.fail[Feeds["GOOGL"].Address] = true
	if prices := FeedPrices(context.Background(), chain); len(prices) != 0 {
		t.Errorf("prices = %v, want none", prices)
	}
}

func TestFeeds_fixedTableMatchesFacts(t *testing.T) {
	want := map[string][2]string{
		"NVDA":  {"0x48D9731AF6cc55b879FE76a4Bd1A6c2C0bDaf944", "Coinbase NVDA (24/7)"},
		"TSLA":  {"0xa5Ccd0315346b9A8A1D0AFEcD7Cc4e820e405e96", "Coinbase TSLA (24/7)"},
		"GOOGL": {"0xdD9b9EC942477AA672a15adF91AC5089BD86cD85", "Coinbase GOOGL (24/7)"},
	}
	if len(Feeds) != 3 {
		t.Fatalf("%d feeds", len(Feeds))
	}
	for sym, w := range want {
		if !strings.EqualFold(Feeds[sym].Address.Hex(), w[0]) || Feeds[sym].Description != w[1] {
			t.Errorf("%s feed differs from the facts", sym)
		}
	}
}
