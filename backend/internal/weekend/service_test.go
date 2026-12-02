package weekend

import (
	"context"
	"errors"
	"math/big"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

type fakeLoans struct {
	in  loan.Inputs
	err error
}

func (f fakeLoans) ReadInputs(context.Context, common.Address) (loan.Inputs, error) {
	return f.in, f.err
}

type fakePerp struct {
	marks map[string]*big.Rat
	err   error
	calls int
}

func (f *fakePerp) Marks(context.Context) (map[string]*big.Rat, error) {
	f.calls++
	return f.marks, f.err
}

func clockAt(t *testing.T, s string) func() time.Time {
	ts := at(t, s)
	return func() time.Time { return ts }
}

const saturday, wednesday = "2026-12-05T17:00:00Z", "2026-12-02T15:00:00Z"

func TestService_closedMarketBuildsTheLine(t *testing.T) {
	perp := &fakePerp{marks: map[string]*big.Rat{"NVDA": rat("173.70")}}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, saturday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if v.State != StateClosed || !v.HasLoan || len(v.Stocks) != 1 || v.Stocks[0].Source != SourcePerp {
		t.Fatalf("view = %+v", v)
	}
	if loan.FormatHealthFactor(v.HealthFactorNow) != "2.00" {
		t.Errorf("now = %v", v.HealthFactorNow)
	}
}

func TestService_openMarketMakesNoPriceCalls(t *testing.T) {
	perp := &fakePerp{}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, wednesday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if v.State != StateOpen || len(v.Stocks) != 0 || perp.calls != 0 {
		t.Fatalf("view = %+v, perp calls = %d", v, perp.calls)
	}
}

func TestService_perpFailureFallsBackToChainlinkForThreeStocks(t *testing.T) {
	perp := &fakePerp{err: errors.New("down")}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 1, 180, 7000), stock("AAPLc", 1, 250, 6000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, saturday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	got := byName(Estimates{Stocks: v.Stocks})
	if got["NVDAc"].Source != SourceChainlink || got["NVDAc"].Estimate.FloatString(2) != "156.26" {
		t.Errorf("NVDAc = %+v", got["NVDAc"])
	}
	if got["AAPLc"].Source != SourceNone {
		t.Errorf("AAPLc = %+v", got["AAPLc"])
	}
	if v.HealthFactorAtEstimate != nil {
		t.Error("no health number while a stock has no estimate")
	}
}

func TestService_noCalendarAndNoLoanAndLoanReadError(t *testing.T) {
	s := Service{Loans: fakeLoans{in: inputs()}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, "2030-01-05T17:00:00Z")}
	if v, err := s.Read(context.Background(), common.Address{}); err != nil || v.State != StateNoCalendar {
		t.Errorf("no calendar: %+v, %v", v, err)
	}
	s = Service{Loans: fakeLoans{}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, saturday)}
	if v, err := s.Read(context.Background(), common.Address{}); err != nil || v.HasLoan || v.State != StateClosed {
		t.Errorf("no loan: %+v, %v", v, err)
	}
	s = Service{Loans: fakeLoans{err: errors.New("chain")}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, saturday)}
	if _, err := s.Read(context.Background(), common.Address{}); err == nil {
		t.Error("a failed loan read must be an error")
	}
}

func TestClockFrom_overrideOnlyInFork(t *testing.T) {
	now, err := ClockFrom(true, "2026-12-05T17:00:00Z")
	if err != nil || now().Format(time.RFC3339) != "2026-12-05T17:00:00Z" {
		t.Fatalf("fork override: %v %v", now(), err)
	}
	live, err := ClockFrom(false, "2026-12-05T17:00:00Z")
	if err != nil || live().Year() < 2026 || live().Format(time.RFC3339) == "2026-12-05T17:00:00Z" {
		t.Fatalf("mainnet must ignore the override: %v %v", live(), err)
	}
	if _, err := ClockFrom(true, "tomorrow"); err == nil {
		t.Error("a bad override must be an error")
	}
}
