package weekend

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/nodeguard"
)

// fakeChain answers feed calls from a table keyed by feed address.
type fakeChain struct {
	desc     map[common.Address]string
	decimals uint8
	answer   map[common.Address]*big.Int
	updated  map[common.Address]int64
	fail     map[common.Address]bool
	// multicallDown fails every Multicall3 call as a whole.
	multicallDown bool
}

// countingChain counts the node calls.
type countingChain struct {
	fakeChain
	calls *int
}

func (c countingChain) CallContract(ctx context.Context, msg ethereum.CallMsg, b *big.Int) ([]byte, error) {
	*c.calls++
	return c.fakeChain.CallContract(ctx, msg, b)
}

// The three feeds, each with its description, decimals and round, are one node call.
func TestFeedPrices_isOneNodeCall(t *testing.T) {
	calls := 0
	prices := FeedPrices(context.Background(), countingChain{goodChain(), &calls}, feedNow)
	if calls != 1 || len(prices) != 3 {
		t.Errorf("%d node calls and %d prices, want 1 and 3", calls, len(prices))
	}
}

// A batch that fails as a whole gives no price: every stock then shows "no weekend estimate for this stock".
func TestFeedPrices_aFailedBatchGivesNoPrice(t *testing.T) {
	chain := goodChain()
	chain.multicallDown = true
	if prices := FeedPrices(context.Background(), chain, feedNow); len(prices) != 0 {
		t.Errorf("prices = %v, want none", prices)
	}
}

var testMulticallABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(`[{"type":"function","name":"aggregate3","stateMutability":"payable",
 "inputs":[{"name":"calls","type":"tuple[]","components":[{"name":"target","type":"address"},{"name":"allowFailure","type":"bool"},{"name":"callData","type":"bytes"}]}],
 "outputs":[{"name":"returnData","type":"tuple[]","components":[{"name":"success","type":"bool"},{"name":"returnData","type":"bytes"}]}]}]`))
	if err != nil {
		panic(err)
	}
	return a
}()

type testCall3 struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}

type testResult3 struct {
	Success    bool
	ReturnData []byte
}

// aggregate answers a Multicall3 aggregate3 call: each read as a call of its own, a failed one as success=false.
func (f fakeChain) aggregate(ctx context.Context, data []byte) ([]byte, error) {
	args, err := testMulticallABI.Methods["aggregate3"].Inputs.Unpack(data[4:])
	if err != nil {
		return nil, err
	}
	calls := *abi.ConvertType(args[0], new([]testCall3)).(*[]testCall3)
	results := make([]testResult3, len(calls))
	for i, c := range calls {
		out, err := f.CallContract(ctx, ethereum.CallMsg{To: &c.Target, Data: c.CallData}, nil)
		results[i] = testResult3{Success: err == nil, ReturnData: out}
	}
	return testMulticallABI.Methods["aggregate3"].Outputs.Pack(results)
}

func (f fakeChain) CallContract(ctx context.Context, msg ethereum.CallMsg, _ *big.Int) ([]byte, error) {
	to := *msg.To
	if strings.EqualFold(to.Hex(), nodeguard.Multicall3) {
		if f.multicallDown {
			return nil, errors.New("rpc down")
		}
		return f.aggregate(ctx, msg.Data)
	}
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
		return feedABI.Methods["latestRoundData"].Outputs.Pack(big.NewInt(7), ans, big.NewInt(1), big.NewInt(f.updated[to]), big.NewInt(7))
	}
	return nil, errors.New("unknown call")
}

var feedNow = time.Date(2026, 12, 5, 17, 0, 0, 0, time.UTC)

func goodChain() fakeChain {
	f := fakeChain{desc: map[common.Address]string{}, decimals: 8, answer: map[common.Address]*big.Int{}, updated: map[common.Address]int64{}, fail: map[common.Address]bool{}}
	for _, feed := range Feeds {
		f.desc[feed.Address] = feed.Description
		f.updated[feed.Address] = feedNow.Unix() - 600 // 10 minutes old
	}
	f.answer[Feeds["NVDA"].Address] = big.NewInt(15_626_000_000)
	f.answer[Feeds["TSLA"].Address] = big.NewInt(42_239_000_000)
	f.answer[Feeds["GOOGL"].Address] = big.NewInt(29_699_000_000)
	return f
}

func TestFeedPrices_readsThreeFeedsWithTheirOwnDecimals(t *testing.T) {
	prices := FeedPrices(context.Background(), goodChain(), feedNow)
	for sym, want := range map[string]string{"NVDA": "156.26", "TSLA": "422.39", "GOOGL": "296.99"} {
		if got := prices[sym].Price; got == nil || got.FloatString(2) != want {
			t.Errorf("%s = %v, want %s", sym, got, want)
		}
	}
	chain := goodChain()
	chain.decimals = 6
	if got := FeedPrices(context.Background(), chain, feedNow)["NVDA"].Price; got == nil || got.FloatString(0) != "15626" {
		t.Errorf("decimals not read from the feed: %v", got)
	}
}

func TestFeedPrices_leavesOutAFeedThatIsWrongOrFailed(t *testing.T) {
	chain := goodChain()
	chain.desc[Feeds["NVDA"].Address] = "Some other feed"
	chain.answer[Feeds["TSLA"].Address] = big.NewInt(0)
	chain.fail[Feeds["GOOGL"].Address] = true
	if prices := FeedPrices(context.Background(), chain, feedNow); len(prices) != 0 {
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

func TestFeedPrices_ageComesFromTheUpdateTime(t *testing.T) {
	chain := goodChain()
	chain.updated[Feeds["NVDA"].Address] = feedNow.Unix() - 1234
	if got := FeedPrices(context.Background(), chain, feedNow)["NVDA"]; got.Age != 1234*time.Second {
		t.Errorf("age = %v, want 1234s", got.Age)
	}
}

func TestFeedPrices_refusesAnAnswerOlderThanTheLimit(t *testing.T) {
	chain := goodChain()
	chain.updated[Feeds["NVDA"].Address] = feedNow.Add(-MaxFeedAge).Unix()               // exactly at the limit: used
	chain.updated[Feeds["TSLA"].Address] = feedNow.Add(-MaxFeedAge - time.Second).Unix() // one second past: refused
	chain.updated[Feeds["GOOGL"].Address] = feedNow.Add(10 * time.Minute).Unix()         // from the future: refused
	prices := FeedPrices(context.Background(), chain, feedNow)
	if prices["NVDA"].Price == nil {
		t.Error("an answer exactly at the limit must be used")
	}
	if prices["TSLA"].Price != nil || prices["GOOGL"].Price != nil {
		t.Errorf("stale or future answers used: %v", prices)
	}
}

// The limit is min(3 x the largest gap, 25 h). Two weeks of rounds with two weekends (2026-11-23 to 2026-12-09, FORK_FACTS
// Weekend line) gave a largest gap of 86,420 s (GOOGL); 3 x 86,420 s is above 25 h, so 25 h wins.
func TestMaxFeedAge_isTheSmallerOfThreeTimesTheLargestGapAnd25Hours(t *testing.T) {
	const largestGap = 86_420 * time.Second
	if want := min(3*largestGap, 25*time.Hour); MaxFeedAge != want {
		t.Errorf("MaxFeedAge = %v, want %v (FORK_FACTS, Weekend line)", MaxFeedAge, want)
	}
}

// An answer 26 hours old was used under the old 43.5 h limit; under 25 h the stock shows no weekend estimate.
func TestFeedPrices_refusesAnAnswer26HoursOld(t *testing.T) {
	chain := goodChain()
	chain.updated[Feeds["GOOGL"].Address] = feedNow.Add(-26 * time.Hour).Unix()
	if got := FeedPrices(context.Background(), chain, feedNow)["GOOGL"]; got.Price != nil {
		t.Errorf("a 26 h old answer was used: %+v", got)
	}
}
