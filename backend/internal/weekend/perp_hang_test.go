package weekend

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
)

// hungPerp is a perp API that never answers until the test ends.
func hungPerp(t *testing.T) *httptest.Server {
	t.Helper()
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	t.Cleanup(func() { close(release); srv.Close() })
	return srv
}

func TestPerpTimeout_isWellUnderTheWebBudget(t *testing.T) {
	if perpCallTimeout > 3*time.Second {
		t.Fatalf("perpCallTimeout = %v, want at most 3 s so the Chainlink read still fits the web call's 10 s", perpCallTimeout)
	}
}

// M1: three page loads at once against a hung perp API share one fetch. Each load ends at about one timeout, not one
// after the other, and each shows the Chainlink price for NVDA, TSLA and GOOGL and no estimate for the others.
func TestService_threeLoadsAgainstAHungPerpAPIAllFallBackInOneTimeout(t *testing.T) {
	const timeout = 300 * time.Millisecond
	perp := NewPerpClient(hungPerp(t).URL)
	perp.http.Timeout = timeout
	s := Service{
		Loans: fakeLoans{in: inputs(stock("NVDAc", 1, 180, 7000), stock("TSLAc", 1, 410, 7000), stock("GOOGLc", 1, 300, 7000), stock("AAPLc", 1, 250, 6000))},
		Perp:  perp, Chain: goodChain(), Now: clockAt(t, saturday),
	}
	var wg sync.WaitGroup
	took := make([]time.Duration, 3)
	views := make([]View, 3)
	errs := make([]error, 3)
	for i := range 3 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			start := time.Now()
			views[i], errs[i] = s.Read(context.Background(), common.Address{})
			took[i] = time.Since(start)
		}()
	}
	wg.Wait()
	for i := range 3 {
		if errs[i] != nil {
			t.Fatalf("load %d: %v", i, errs[i])
		}
		if took[i] > timeout+timeout/2 {
			t.Errorf("load %d took %v, want about one timeout (%v)", i, took[i], timeout)
		}
		got := byName(views[i].Stocks)
		for _, sym := range []string{"NVDAc", "TSLAc", "GOOGLc"} {
			if got[sym].Source != SourceChainlink {
				t.Errorf("load %d: %s = %+v, want the Chainlink price", i, sym, got[sym])
			}
		}
		for _, sym := range []string{"AAPLc", "AMZNc", "METAc", "MSFTc", "SPCXc"} {
			if got[sym].Source != SourceNone {
				t.Errorf("load %d: %s = %+v, want no estimate", i, sym, got[sym])
			}
		}
	}
}

// M1: a failure is kept for the cache time: five reads within 30 s after one 429 make one API call.
func TestPerpMarks_aFailureIsKeptForTheCacheTime(t *testing.T) {
	var hits atomic.Int32
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		hits.Add(1)
		w.WriteHeader(http.StatusTooManyRequests)
	}))
	defer srv.Close()
	c := NewPerpClient(srv.URL)
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c.now = func() time.Time { return now }
	for i := range 5 {
		if _, err := c.Marks(context.Background()); err == nil {
			t.Fatalf("read %d: want an error", i)
		}
		now = now.Add(5 * time.Second)
	}
	if hits.Load() != 1 {
		t.Fatalf("API calls = %d, want 1 within the cache time", hits.Load())
	}
	now = now.Add(30 * time.Second)
	_, _ = c.Marks(context.Background())
	if hits.Load() != 2 {
		t.Fatalf("API calls = %d, want a new call after the cache time", hits.Load())
	}
}

// M1: a cancelled request stops waiting at once, also while another load holds the fetch.
func TestPerpMarks_aCancelledRequestReturnsAtOnce(t *testing.T) {
	c := NewPerpClient(hungPerp(t).URL)
	c.http.Timeout = 2 * time.Second
	first := make(chan struct{})
	go func() { _, _ = c.Marks(context.Background()); close(first) }() // takes the fetch and hangs
	time.Sleep(100 * time.Millisecond)
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := c.Marks(ctx)
	if err == nil || time.Since(start) > 500*time.Millisecond {
		t.Fatalf("err = %v after %v, want a context error within 500 ms", err, time.Since(start))
	}
	<-first
}
