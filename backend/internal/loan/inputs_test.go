package loan

import (
	"context"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
)

// oneByOne is the loan's inputs read one call at a time, as the health page reads them: the answer ReadInputs must give.
func oneByOne(ctx context.Context, r *Reader, who common.Address) (Inputs, error) {
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, who)
	if err != nil {
		return Inputs{}, err
	}
	if data.BorrowCount.Sign() == 0 {
		return Inputs{}, nil
	}
	collateral, debt, err := readPositions(ctx, r.eth, r.cfg.Spoke, who)
	if err != nil {
		return Inputs{}, err
	}
	oracleOut, err := call(ctx, r.eth, r.cfg.Spoke, "ORACLE")
	if err != nil {
		return Inputs{}, err
	}
	var prices []StockPrice
	for _, id := range stockReserveOrder {
		p, err := readPrice(ctx, r.eth, oracleOut[0].(common.Address), id)
		if err != nil {
			return Inputs{}, err
		}
		prices = append(prices, StockPrice{Symbol: reserveSymbols[id], PriceE8: p})
	}
	return Inputs{HasLoan: true, HealthFactor: data.HealthFactor, Collateral: collateral, Debt: debt, StockPrices: prices}, nil
}

// The weekend line's loan read is at most three node calls (Multicall3 batches), and gives the same answer as the reads one by one.
func TestReadInputs_isAtMostThreeNodeCalls_withTheSameAnswer(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	ctx := context.Background()
	for _, c := range []struct {
		name  string
		node  guardNode
		calls int
	}{
		{"no collateral flagged", guardNode{healthE2: 130}, 2},
		{"one stock held", guardNode{healthE2: 130, flagged: true}, 3},
		{"two stocks held", guardNode{healthE2: 141, flagged: true, otherStock: 300_000_000}, 3},
		{"no loan", guardNode{healthE2: 130, noLoan: true}, 1},
	} {
		t.Run(c.name, func(t *testing.T) {
			var got Inputs
			n := c.node
			calls := n.count(t, func(r *Reader) error {
				var err error
				got, err = r.ReadInputs(ctx, who)
				return err
			})
			if calls != c.calls {
				t.Errorf("%d node calls, want %d", calls, c.calls)
			}
			var want Inputs
			ref := c.node
			ref.count(t, func(r *Reader) error {
				var err error
				want, err = oneByOne(ctx, r, who)
				return err
			})
			if !reflect.DeepEqual(got, want) {
				t.Errorf("batched answer differs from the one-by-one reads:\n got %+v\nwant %+v", got, want)
			}
		})
	}
}

// A read the answer needs that fails gives an error, never a partial answer. A read the one-by-one path would not have made
// (the details of a reserve the loan does not use) is ignored when it fails, as before.
func TestReadInputs_aFailedNeededReadFailsTheRead_anUnneededOneDoesNot(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	for _, c := range []struct {
		name    string
		refuse  func(string, int64) bool
		wantErr string
	}{
		{"account data", func(m string, _ int64) bool { return m == "getUserAccountData" }, "spoke read"},
		{"oracle address", func(m string, _ int64) bool { return m == "ORACLE" }, "positions"},
		{"reserve count", func(m string, _ int64) bool { return m == "getReserveCount" }, "positions"},
		{"status of a reserve not used", func(m string, id int64) bool { return m == "getUserReserveStatus" && id == 2 }, "positions"},
		{"supplied amount of a held stock", func(m string, id int64) bool { return m == "getUserSuppliedAssets" && id == 5 }, "positions"},
		{"reserve of a held stock", func(m string, id int64) bool { return m == "getReserve" && id == 5 }, "positions"},
		{"position of a held stock", func(m string, id int64) bool { return m == "getUserPosition" && id == 5 }, "positions"},
		{"collateral factor of a held stock", func(m string, id int64) bool { return m == "getDynamicReserveConfig" && id == 5 }, "positions"},
		{"price of a held stock", func(m string, id int64) bool { return m == "getReservePrice" && id == 5 }, "positions"},
		{"debt", func(m string, _ int64) bool { return m == "getUserTotalDebt" }, "positions"},
		{"USDC reserve", func(m string, id int64) bool { return m == "getReserve" && id == usdcReserve }, "positions"},
		{"USDC price", func(m string, id int64) bool { return m == "getReservePrice" && id == usdcReserve }, "positions"},
		{"price of a stock not held", func(m string, id int64) bool { return m == "getReservePrice" && id == 3 }, "stock prices"},
		{"supplied amount of a reserve not used", func(m string, id int64) bool { return m == "getUserSuppliedAssets" && id == 2 }, ""},
		{"reserve of a reserve not used", func(m string, id int64) bool { return m == "getReserve" && id == 2 }, ""},
		{"position of a reserve not used", func(m string, id int64) bool { return m == "getUserPosition" && id == 0 }, ""},
	} {
		t.Run(c.name, func(t *testing.T) {
			n := guardNode{healthE2: 130, flagged: true, refuse: c.refuse}
			var err error
			n.countAll(t, nil, func(r *Reader) error {
				_, err = r.ReadInputs(context.Background(), who)
				return nil
			})
			switch {
			case c.wantErr == "" && err != nil:
				t.Errorf("error %v, want none: the one-by-one path never reads it", err)
			case c.wantErr != "" && err == nil:
				t.Errorf("no error: a failed read was shown as a clean answer")
			case c.wantErr != "" && !strings.HasPrefix(err.Error(), c.wantErr+":"):
				t.Errorf("error %q, want it to start with %q", err, c.wantErr)
			}
		})
	}
}

// A no-loan address needs only the account data: the other reads of the first batch may fail.
func TestReadInputs_noLoan_ignoresTheOtherReadsOfTheFirstBatch(t *testing.T) {
	n := guardNode{healthE2: 130, noLoan: true, refuse: func(m string, _ int64) bool { return m != "getUserAccountData" }}
	var got Inputs
	n.count(t, func(r *Reader) error {
		var err error
		got, err = r.ReadInputs(context.Background(), common.HexToAddress("0xb0b"))
		return err
	})
	if got.HasLoan {
		t.Error("a loan where there is none")
	}
}

// A batch call that fails as a whole is an error.
func TestReadInputs_aFailedBatchIsAnError(t *testing.T) {
	n := guardNode{healthE2: 130, flagged: true, multicallDown: true}
	var err error
	n.countAll(t, nil, func(r *Reader) error {
		_, err = r.ReadInputs(context.Background(), common.HexToAddress("0xb0b"))
		return nil
	})
	if err == nil || !strings.HasPrefix(err.Error(), "spoke read:") {
		t.Errorf("error %v, want a spoke read error", err)
	}
}

// The guard's feed ages for the held stocks: one oracle read, then one batch of sources and one batch of rounds, whatever the number of stocks.
func TestStockFeedUpdates_isThreeNodeCalls_andAFailedRoundIsAnError(t *testing.T) {
	ctx := context.Background()
	symbols := []string{"NVDAc", "AMZNc", "TSLAc"}
	n := guardNode{healthE2: 130}
	var got map[string]time.Time
	calls := n.count(t, func(r *Reader) error {
		var err error
		got, err = r.StockFeedUpdates(ctx, symbols)
		return err
	})
	if calls != 3 {
		t.Errorf("%d node calls, want 3", calls)
	}
	for _, s := range symbols {
		if !got[s].Equal(time.Unix(1_800_000_000, 0)) {
			t.Errorf("%s updated %v", s, got[s])
		}
	}
	for _, refused := range []string{"getReserveSource", "latestRoundData", "ORACLE"} {
		bad := guardNode{healthE2: 130, refuse: func(m string, _ int64) bool { return m == refused }}
		var err error
		bad.countAll(t, nil, func(r *Reader) error {
			_, err = r.StockFeedUpdates(ctx, symbols)
			return nil
		})
		if err == nil {
			t.Errorf("%s refused: no error", refused)
		}
	}
	unknown := guardNode{healthE2: 130}
	var err error
	unknown.countAll(t, nil, func(r *Reader) error {
		_, err = r.StockFeedUpdates(ctx, []string{"NVDAc", "USDC"})
		return nil
	})
	if err == nil {
		t.Error("an unknown stock symbol gave no error")
	}
}
