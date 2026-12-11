package weekend

import (
	"context"
	"errors"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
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
	marks map[string]Quote
	err   error
	calls int
}

func (f *fakePerp) Marks(context.Context) (map[string]Quote, error) {
	f.calls++
	return f.marks, f.err
}

func clockAt(t *testing.T, s string) func() time.Time {
	ts := at(t, s)
	return func() time.Time { return ts }
}

const saturday, wednesday = "2026-12-05T17:00:00Z", "2026-12-02T15:00:00Z"

func TestService_pausedFeedsBuildTheLine(t *testing.T) {
	perp := &fakePerp{marks: map[string]Quote{"NVDA": q("173.70", 0)}}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, saturday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if v.State != StatePaused || !v.HasLoan || len(v.Stocks) != 8 || byName(v.Stocks)["NVDAc"].Source != SourcePerp {
		t.Fatalf("view = %+v", v)
	}
	if loan.FormatHealthFactor(v.HealthFactorNow) != "2.00" {
		t.Errorf("now = %v", v.HealthFactorNow)
	}
}

// tuesdayNight is Tue Dec 1 23:00 EST: the US market is closed but the 24/5 feeds are live, so the page does not say paused.
const tuesdayNight = "2026-12-02T04:00:00Z"

func TestService_liveFeedsMakeNoPriceCalls(t *testing.T) {
	for _, now := range []string{wednesday, tuesdayNight} {
		perp := &fakePerp{}
		s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, now)}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatal(err)
		}
		if v.State != StateLive || len(v.Stocks) != 0 || perp.calls != 0 {
			t.Fatalf("%s: view = %+v, perp calls = %d", now, v, perp.calls)
		}
	}
}

func TestService_perpFailureFallsBackToChainlinkForThreeStocks(t *testing.T) {
	perp := &fakePerp{err: errors.New("down")}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 1, 180, 7000), stock("AAPLc", 1, 250, 6000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, saturday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	got := byName(v.Stocks)
	if got["NVDAc"].Source != SourceChainlink || got["NVDAc"].Estimate.FloatString(2) != "156.26" {
		t.Errorf("NVDAc = %+v", got["NVDAc"])
	}
	if got["AAPLc"].Source != SourceNone {
		t.Errorf("AAPLc = %+v", got["AAPLc"])
	}
	// NVDAc and AAPLc held: NVDAc moves to the feed price 156.26, AAPLc has none and stays.
	if v.HealthFactorAtEstimate == nil {
		t.Error("health at the estimate must be shown: one held stock has a feed estimate")
	}
}

func TestService_staleFeedGivesNoEstimate(t *testing.T) {
	chain := goodChain()
	for _, f := range Feeds {
		chain.updated[f.Address] = feedNow.Add(-MaxFeedAge - time.Minute).Unix()
	}
	perp := &fakePerp{err: errors.New("down")}
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 1, 180, 7000))}, Perp: perp, Chain: chain, Now: clockAt(t, saturday)}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if n := byName(v.Stocks)["NVDAc"]; n.Source != SourceNone || v.HealthFactorAtEstimate != nil {
		t.Errorf("NVDAc = %+v, health at estimate %v", n, v.HealthFactorAtEstimate)
	}
}

func TestService_noCalendarAndNoLoanAndLoanReadError(t *testing.T) {
	s := Service{Loans: fakeLoans{in: inputs()}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, "2030-01-05T17:00:00Z")}
	if v, err := s.Read(context.Background(), common.Address{}); err != nil || v.State != StateNoCalendar {
		t.Errorf("no calendar: %+v, %v", v, err)
	}
	s = Service{Loans: fakeLoans{}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, saturday)}
	if v, err := s.Read(context.Background(), common.Address{}); err != nil || v.HasLoan || v.State != StatePaused {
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

// A perp call that times out, or fails, gives the Chainlink 24/7 price for NVDA, TSLA and GOOGL, and no estimate for the others.
func TestService_perpTimeoutOrErrorFallsToChainlinkOrNone(t *testing.T) {
	release := make(chan struct{})
	silent := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	defer silent.Close()
	defer close(release)
	timedOut := NewPerpClient(silent.URL)
	timedOut.http.Timeout = 100 * time.Millisecond
	for name, perp := range map[string]PerpPrices{"timeout": timedOut, "error": &fakePerp{err: errors.New("403")}} {
		s := Service{
			Loans: fakeLoans{in: inputs(stock("NVDAc", 1, 180, 7000), stock("TSLAc", 1, 410, 7000), stock("GOOGLc", 1, 300, 7000), stock("AAPLc", 1, 250, 6000))},
			Perp:  perp, Chain: goodChain(), Now: clockAt(t, saturday),
		}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		got := byName(v.Stocks)
		for _, sym := range []string{"NVDAc", "TSLAc", "GOOGLc"} {
			if got[sym].Source != SourceChainlink || got[sym].Estimate == nil {
				t.Errorf("%s: %s = %+v, want a Chainlink estimate", name, sym, got[sym])
			}
		}
		for _, sym := range []string{"AAPLc", "AMZNc", "METAc", "MSFTc", "SPCXc"} {
			if got[sym].Source != SourceNone || got[sym].Estimate != nil {
				t.Errorf("%s: %s = %+v, want no estimate", name, sym, got[sym])
			}
		}
	}
}

// The warning window: from 24 h before a feed pause starts until the pause ends. Friday 19:59 EST is
// 2026-12-05T00:59Z, Thursday 19:59 EST is 2026-12-04T00:59Z. Before the pause the view carries the stressed health
// factor and no perp call is made; during the pause it carries the perp estimate.
func stressTen() (Move, bool) { return Move{Percent: rat("12.5"), Window: "test window"}, true }

func TestService_warningWindowOpens24hBeforeThePause(t *testing.T) {
	cases := []struct {
		name, now string
		window    bool
		state     State
	}{
		{"Thursday 19:59 is outside", "2026-12-04T00:59:00Z", false, StateLive},
		{"Thursday 20:00 is inside", "2026-12-04T01:00:00Z", true, StateLive},
		{"Friday 19:59 is inside", "2026-12-05T00:59:00Z", true, StateLive},
		{"Friday 20:00 is the pause", "2026-12-05T01:00:00Z", true, StatePaused},
		{"Sunday 19:59 is still the pause", "2026-12-07T00:59:00Z", true, StatePaused},
		{"Sunday 20:00 is outside", "2026-12-07T01:00:00Z", false, StateLive},
	}
	for _, c := range cases {
		perp := &fakePerp{marks: map[string]Quote{"NVDA": q("173.70", 0)}}
		s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: perp, Chain: goodChain(), Now: clockAt(t, c.now), StressMove: stressTen}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatal(err)
		}
		if v.State != c.state || v.WarningWindow != c.window {
			t.Errorf("%s: state %s window %v", c.name, v.State, v.WarningWindow)
		}
		if c.window != (v.PauseStart != nil && v.PauseEnd != nil) {
			t.Errorf("%s: pause %v to %v", c.name, v.PauseStart, v.PauseEnd)
		}
		beforePause := c.window && c.state == StateLive
		if beforePause != (v.HealthFactorStressed != nil) || (c.state == StatePaused) != (v.HealthFactorAtEstimate != nil) {
			t.Errorf("%s: stressed %v, estimate %v", c.name, v.HealthFactorStressed, v.HealthFactorAtEstimate)
		}
		if c.state == StateLive && perp.calls != 0 {
			t.Errorf("%s: %d perp calls while the feeds are live", c.name, perp.calls)
		}
	}
}

func TestService_beforeThePauseTheStressIsTheMoveOnEveryHeldStock(t *testing.T) {
	// 10 NVDAc at 180, factor 70%, debt 1000: 12.5% lower gives 1102.5 / 1000.
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, "2026-12-05T00:00:00Z"), StressMove: stressTen}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if v.HealthFactorStressed.Cmp(wad("1.1025")) != 0 || v.Stress == nil || v.Stress.Window != "test window" || v.Stress.Percent.Cmp(rat("12.5")) != 0 {
		t.Errorf("stressed %v, move %+v", v.HealthFactorStressed, v.Stress)
	}
	if !v.PauseStart.Equal(at(t, "2026-12-05T01:00:00Z")) || !v.PauseEnd.Equal(at(t, "2026-12-07T01:00:00Z")) || !v.Now.Equal(at(t, "2026-12-05T00:00:00Z")) {
		t.Errorf("times: %v %v %v", v.PauseStart, v.PauseEnd, v.Now)
	}
}

func TestService_noStressSourceMeansNoStressBeforeThePause(t *testing.T) {
	s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, "2026-12-05T00:00:00Z")}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil || v.HealthFactorStressed != nil || v.Stress != nil || !v.WarningWindow {
		t.Errorf("%+v, %v", v, err)
	}
}

func TestService_warningWindowWithNoLoanHasNoEstimateOrStress(t *testing.T) {
	s := Service{Loans: fakeLoans{}, Perp: &fakePerp{}, Chain: goodChain(), Now: clockAt(t, "2026-12-05T00:00:00Z"), StressMove: stressTen}
	v, err := s.Read(context.Background(), common.Address{})
	if err != nil || v.HasLoan || v.HealthFactorAtEstimate != nil || v.HealthFactorStressed != nil {
		t.Errorf("%+v, %v", v, err)
	}
}

type fakeGuardFeeds struct {
	updates map[string]time.Time
	err     error
}

func (f fakeGuardFeeds) StockFeedUpdates(_ context.Context, symbols []string) (map[string]time.Time, error) {
	if f.err != nil {
		return nil, f.err
	}
	out := map[string]time.Time{}
	for _, s := range symbols {
		out[s] = f.updates[s]
	}
	return out, nil
}

// The guard reads each held stock's feed updatedAt; the oldest one sets the age. The contract accepts a feed up to and
// including MaxFeedAge, so at exactly 25 h the guard can still act.
func TestService_guardCanActUntilTheOldestHeldFeedPassesTheLimit(t *testing.T) {
	now := at(t, saturday)
	cases := []struct {
		name   string
		age    time.Duration
		canAct bool
	}{
		{"just under 25 h", 25*time.Hour - time.Second, true},
		{"exactly 25 h", 25 * time.Hour, true},
		{"just over 25 h", 25*time.Hour + time.Second, false},
	}
	for _, c := range cases {
		feeds := fakeGuardFeeds{updates: map[string]time.Time{"NVDAc": now.Add(-c.age), "TSLAc": now.Add(-time.Hour)}}
		s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000), stock("TSLAc", 1, 400, 7000))}, Perp: &fakePerp{}, Chain: goodChain(), Feeds: feeds, Now: clockAt(t, saturday)}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatal(err)
		}
		if v.State != StatePaused || v.GuardFeedAge == nil || v.GuardCanAct == nil || v.GuardStopsAt == nil {
			t.Fatalf("%s: guard fields missing: %+v", c.name, v)
		}
		if *v.GuardFeedAge != c.age || *v.GuardCanAct != c.canAct || !v.GuardStopsAt.Equal(now.Add(-c.age).Add(MaxFeedAge)) {
			t.Errorf("%s: age %v canAct %v stops %v", c.name, *v.GuardFeedAge, *v.GuardCanAct, v.GuardStopsAt)
		}
	}
}

func TestService_guardAgeIsUnknownWhenAFeedCannotBeRead(t *testing.T) {
	now := at(t, saturday)
	good := map[string]time.Time{"NVDAc": now.Add(-time.Hour)}
	for name, feeds := range map[string]GuardFeeds{
		"read error":      fakeGuardFeeds{err: errors.New("rpc down")},
		"no feeds source": nil,
	} {
		s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: &fakePerp{}, Chain: goodChain(), Feeds: feeds, Now: clockAt(t, saturday)}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatal(err)
		}
		if v.GuardCanAct != nil || v.GuardFeedAge != nil || v.GuardStopsAt != nil {
			t.Errorf("%s: unknown age must carry no guard fields: %+v", name, v)
		}
	}
	s := Service{Loans: fakeLoans{in: inputs(usdc(100, 8000))}, Perp: &fakePerp{}, Chain: goodChain(), Feeds: fakeGuardFeeds{updates: good}, Now: clockAt(t, saturday)}
	if v, _ := s.Read(context.Background(), common.Address{}); v.GuardCanAct != nil {
		t.Errorf("no stock held: %+v", v)
	}
}

func TestService_guardFieldsAreSetOnlyWhilePaused(t *testing.T) {
	for _, now := range []string{wednesday, "2026-12-05T00:59:00Z"} {
		feeds := fakeGuardFeeds{updates: map[string]time.Time{"NVDAc": at(t, now).Add(-time.Hour)}}
		s := Service{Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))}, Perp: &fakePerp{}, Chain: goodChain(), Feeds: feeds, Now: clockAt(t, now)}
		v, err := s.Read(context.Background(), common.Address{})
		if err != nil {
			t.Fatal(err)
		}
		if v.GuardCanAct != nil || v.GuardFeedAge != nil || v.GuardStopsAt != nil {
			t.Errorf("%s: live view has guard fields: %+v", now, v)
		}
	}
}

// oneAtATimeNode is a node that hangs on a read sent while another read is still in flight, as a local fork did with two
// cold reads at once: the second read waits until its caller gives up. A read alone takes 100 ms.
type oneAtATimeNode struct {
	inFlight *atomic.Int32
}

func (n oneAtATimeNode) enter(ctx context.Context) error {
	if n.inFlight.Add(1) > 1 {
		<-ctx.Done()
		n.inFlight.Add(-1)
		return ctx.Err()
	}
	time.Sleep(100 * time.Millisecond)
	n.inFlight.Add(-1)
	return nil
}

type oneAtATimeFeeds struct {
	oneAtATimeNode
	fakeGuardFeeds
}

func (f oneAtATimeFeeds) StockFeedUpdates(ctx context.Context, symbols []string) (map[string]time.Time, error) {
	if err := f.enter(ctx); err != nil {
		return nil, err
	}
	return f.fakeGuardFeeds.StockFeedUpdates(ctx, symbols)
}

type oneAtATimeChain struct {
	oneAtATimeNode
	fakeChain
}

func (c oneAtATimeChain) CallContract(ctx context.Context, msg ethereum.CallMsg, b *big.Int) ([]byte, error) {
	if err := c.enter(ctx); err != nil {
		return nil, err
	}
	return c.fakeChain.CallContract(ctx, msg, b)
}

// A held stock on the paused clock, no perp price for it: the read needs the guard's feed ages and the 24/7 feed batch. They go
// to the node one after the other, so a node that serves one read at a time answers both, well inside the caller's time.
func TestService_heldStockWhilePaused_readsGuardFeedsAndFeedPricesOneAfterTheOther(t *testing.T) {
	now := at(t, saturday)
	node := oneAtATimeNode{inFlight: new(atomic.Int32)}
	s := Service{
		Loans: fakeLoans{in: inputs(stock("NVDAc", 10, 180, 7000))},
		Perp:  &fakePerp{err: errors.New("down")},
		Chain: oneAtATimeChain{node, goodChain()},
		Feeds: oneAtATimeFeeds{node, fakeGuardFeeds{updates: map[string]time.Time{"NVDAc": now.Add(-time.Hour)}}},
		Now:   clockAt(t, saturday),
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	began := time.Now()
	v, err := s.Read(ctx, common.Address{})
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(began); took > time.Second {
		t.Errorf("read took %v: a call waited for the other one", took)
	}
	if v.GuardCanAct == nil || !*v.GuardCanAct {
		t.Errorf("guard fields missing: %+v", v)
	}
	if nvda := byName(v.Stocks)["NVDAc"]; nvda.Source != SourceChainlink || nvda.Estimate == nil {
		t.Errorf("NVDAc has no 24/7 feed estimate: %+v", nvda)
	}
}
