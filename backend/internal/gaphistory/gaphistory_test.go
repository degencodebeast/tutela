package gaphistory_test

import (
	"context"
	"errors"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"

	"tutela/backend/internal/gap"
	"tutela/backend/internal/gaphistory"
)

const base = int64(1788220800) // 2026-09-01 00:00 UTC; block n has time base + n hours
const latest = uint64(336)

var (
	spoke  = common.HexToAddress("0x1111")
	oracle = common.HexToAddress("0x2222")
	pAAA   = common.HexToAddress("0xa000")
	aAAA1  = common.HexToAddress("0xa001")
	aAAA2  = common.HexToAddress("0xa002")
	pUSDC  = common.HexToAddress("0xc000")
	pBBB   = common.HexToAddress("0xb000")
	aBBB1  = common.HexToAddress("0xb001")
)

type logCall struct{ from, to uint64 }

type fakeChain struct {
	logs     []types.Log
	calls    []logCall
	logErr   error
	addrsSeq [][]common.Address
}

func (f *fakeChain) Latest(context.Context) (uint64, error) { return latest, nil }
func (f *fakeChain) BlockTime(_ context.Context, n uint64) (uint64, error) {
	return uint64(base) + n*3600, nil
}

func pack(t string, v any) []byte {
	ty, _ := abi.NewType(t, "", nil)
	b, err := abi.Arguments{{Type: ty}}.Pack(v)
	if err != nil {
		panic(err)
	}
	return b
}

func sel(sig string) string { return string(crypto.Keccak256([]byte(sig))[:4]) }

func (f *fakeChain) Call(_ context.Context, to common.Address, data []byte, _ uint64) ([]byte, error) {
	s := string(data[:4])
	switch {
	case to == spoke && s == sel("ORACLE()"):
		return pack("address", oracle), nil
	case to == spoke && s == sel("getReserveCount()"):
		return pack("uint256", big.NewInt(3)), nil
	case to == oracle && s == sel("getReserveSource(uint256)"):
		return pack("address", []common.Address{pAAA, pUSDC, pBBB}[new(big.Int).SetBytes(data[4:]).Int64()]), nil
	case s == sel("description()"):
		return pack("string", map[common.Address]string{pAAA: "Coinbase AAA", pUSDC: "Capped USDC/USD", pBBB: "Coinbase BBB"}[to]), nil
	case s == sel("decimals()"):
		return pack("uint8", uint8(8)), nil
	case s == sel("phaseId()"):
		return pack("uint16", map[common.Address]uint16{pAAA: 2, pBBB: 1}[to]), nil
	case s == sel("phaseAggregators(uint16)"):
		phase := new(big.Int).SetBytes(data[4:]).Int64()
		if to == pAAA {
			return pack("address", []common.Address{{}, aAAA1, aAAA2}[phase]), nil
		}
		return pack("address", aBBB1), nil
	}
	return nil, errors.New("unexpected call")
}

func (f *fakeChain) Logs(_ context.Context, addrs []common.Address, topic common.Hash, from, to uint64) ([]types.Log, error) {
	f.calls = append(f.calls, logCall{from, to})
	f.addrsSeq = append(f.addrsSeq, addrs)
	if f.logErr != nil {
		return nil, f.logErr
	}
	var out []types.Log
	for _, l := range f.logs {
		if l.BlockNumber < from || l.BlockNumber > to || l.Topics[0] != topic {
			continue
		}
		for _, a := range addrs {
			if a == l.Address {
				out = append(out, l)
			}
		}
	}
	return out, nil
}

func logAt(agg common.Address, block uint64, price int64) types.Log {
	return types.Log{
		Address: agg, BlockNumber: block, Index: 0,
		Topics: []common.Hash{gaphistory.AnswerUpdated, common.BigToHash(big.NewInt(price * 1e8)), common.BigToHash(big.NewInt(int64(block)))},
		Data:   common.BigToHash(big.NewInt(base + int64(block)*3600)).Bytes(),
	}
}

func newChain() *fakeChain {
	return &fakeChain{logs: []types.Log{
		logAt(aAAA1, 30, 100), logAt(aAAA1, 49, 100), logAt(aAAA2, 60, 80), logAt(aAAA2, 99, 80), logAt(aAAA2, 110, 88),
		logAt(aBBB1, 31, 50), logAt(aBBB1, 49, 50), logAt(aBBB1, 60, 52), logAt(aBBB1, 99, 52), logAt(aBBB1, 110, 50),
	}}
}

func windows(time.Time, time.Time) ([][2]time.Time, error) {
	at := func(n int64) time.Time { return time.Unix(base+n*3600, 0).UTC() }
	return [][2]time.Time{{at(50), at(60)}, {at(100), at(110)}}, nil
}

func params(rng uint64) gaphistory.Params {
	return gaphistory.Params{
		Spoke: spoke, RangeSize: rng, Windows: windows,
		From: time.Unix(base+24*3600, 0).UTC(), To: time.Unix(base+200*3600, 0).UTC(),
	}
}

func TestBuildFindsEachStocksWorstGapAcrossAPhaseChangeAndTheLargest(t *testing.T) {
	res, err := gaphistory.Build(context.Background(), newChain(), params(1000))
	if err != nil {
		t.Fatal(err)
	}
	if len(res.Stocks) != 2 || res.Stocks[0].Symbol != "AAA" || res.Stocks[1].Symbol != "BBB" {
		t.Fatalf("stocks %+v", res.Stocks)
	}
	a, b := res.Stocks[0], res.Stocks[1]
	if a.Percent != "-20.00" || a.Before != "100.00" || a.After != "80.00" || a.Date != "2026-09-03" || a.Updates != 5 || a.HistoryFrom != "2026-09-02" {
		t.Fatalf("AAA %+v", a)
	}
	if len(a.Aggregators) != 2 || a.Aggregators[0] != aAAA1.Hex() || a.Aggregators[1] != aAAA2.Hex() || a.Proxy != pAAA.Hex() || a.Reserve != 0 {
		t.Fatalf("AAA chain %+v", a)
	}
	if b.Percent != "4.00" || b.Before != "50.00" || b.After != "52.00" || b.Reserve != 2 {
		t.Fatalf("BBB %+v", b)
	}
	if res.Largest.Symbol != "AAA" || res.Largest.Percent != "-20.00" {
		t.Fatalf("largest %+v", res.Largest)
	}
	// BBB falls 3.85% across window 2 (52 to 50); AAA's fall is its -20.00%; BBB's rise is not a fall.
	if a.FallPercent != "-20.00" || a.FallDate != "2026-09-03" || b.FallPercent != "-3.85" || b.FallDate != "2026-09-05" {
		t.Fatalf("falls %+v %+v", a, b)
	}
	if res.LargestFall.Symbol != "AAA" || res.LargestFall.Percent != "-20.00" {
		t.Fatalf("largest fall %+v", res.LargestFall)
	}
	if res.Window.FromBlock != 24 || res.Window.ToBlock != 199 || res.Window.Text != "Chainlink feed data on Base, Sep 2 to Sep 9, 2026" {
		t.Fatalf("window %+v", res.Window)
	}
	if res.Source.Spoke != spoke.Hex() || res.Source.Oracle != oracle.Hex() {
		t.Fatalf("source %+v", res.Source)
	}
}

func TestBuildReadsLogsInRangesOfTheGivenSizeForAllAggregatorsAtOnce(t *testing.T) {
	c := newChain()
	if _, err := gaphistory.Build(context.Background(), c, params(70)); err != nil {
		t.Fatal(err)
	}
	want := []logCall{{24, 93}, {94, 163}, {164, 199}}
	if len(c.calls) != 3 || c.calls[0] != want[0] || c.calls[1] != want[1] || c.calls[2] != want[2] {
		t.Fatalf("calls %+v", c.calls)
	}
	if len(c.addrsSeq[0]) != 3 {
		t.Fatalf("addresses %v", c.addrsSeq[0])
	}
}

func TestBuildStopsOnALogErrorWithoutRetry(t *testing.T) {
	c := newChain()
	c.logErr = errors.New("range too large")
	_, err := gaphistory.Build(context.Background(), c, params(1000))
	if err == nil || !strings.Contains(err.Error(), "range too large") {
		t.Fatalf("err %v", err)
	}
	if len(c.calls) != 1 {
		t.Fatalf("retried: %d calls", len(c.calls))
	}
}

func TestBuildResultIsServedAsASourceWithTheSameNumbers(t *testing.T) {
	res, _ := gaphistory.Build(context.Background(), newChain(), params(1000))
	src, err := gap.FromResult(res)
	if err != nil {
		t.Fatal(err)
	}
	if g := src.All()[0]; g.Symbol != "AAA" || g.Percent != -20 || g.Before != 100 {
		t.Fatalf("%+v", g)
	}
}

func TestEncodeIsStableAndReadsBack(t *testing.T) {
	res, _ := gaphistory.Build(context.Background(), newChain(), params(1000))
	one, err := gaphistory.Encode(res)
	if err != nil {
		t.Fatal(err)
	}
	two, _ := gaphistory.Encode(res)
	if string(one) != string(two) {
		t.Fatal("bytes differ between two encodes")
	}
	back, err := gap.ParseResult(one)
	if err != nil || len(back.Stocks) != 2 || back.Largest.Symbol != "AAA" {
		t.Fatalf("read back: %v %+v", err, back)
	}
	if strings.Count(string(one), "\n") != 10 {
		t.Fatalf("layout:\n%s", one)
	}
}

func TestLargestFallIsTheMostNegativeMoveNeverARise(t *testing.T) {
	c := &fakeChain{logs: []types.Log{
		logAt(aAAA1, 30, 100), logAt(aAAA1, 49, 100), logAt(aAAA2, 60, 130), logAt(aAAA2, 99, 130), logAt(aAAA2, 110, 117),
		logAt(aBBB1, 31, 50), logAt(aBBB1, 49, 50), logAt(aBBB1, 60, 52), logAt(aBBB1, 99, 52), logAt(aBBB1, 110, 50),
	}}
	res, err := gaphistory.Build(context.Background(), c, params(1000))
	if err != nil {
		t.Fatal(err)
	}
	// AAA: +30.00% then -10.00%. BBB: +4.00% then -3.85%. The largest move is the AAA rise; the largest fall is the AAA -10.00%.
	if res.Largest.Symbol != "AAA" || res.Largest.Percent != "30.00" {
		t.Fatalf("largest %+v", res.Largest)
	}
	if res.LargestFall.Symbol != "AAA" || res.LargestFall.Percent != "-10.00" || res.LargestFall.Date != "2026-09-05" {
		t.Fatalf("largest fall %+v", res.LargestFall)
	}
	if res.Stocks[0].FallPercent != "-10.00" || res.Stocks[1].FallPercent != "-3.85" {
		t.Fatalf("falls %+v", res.Stocks)
	}
}
