package weekend

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func fixtureServer(t *testing.T, hits *atomic.Int32) *httptest.Server {
	t.Helper()
	body, err := os.ReadFile("testdata/metaAndAssetCtxs.json")
	if err != nil {
		t.Fatal(err)
	}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.Method != http.MethodPost || r.URL.Path != "/info" || r.Header.Get("Content-Type") != "application/json" {
			http.Error(w, "bad request", http.StatusBadRequest)
			return
		}
		buf := make([]byte, 200)
		n, _ := r.Body.Read(buf)
		if string(buf[:n]) != `{"type":"metaAndAssetCtxs","dex":"xyz"}` {
			http.Error(w, "bad body", http.StatusBadRequest)
			return
		}
		_, _ = w.Write(body)
	}))
	t.Cleanup(srv.Close)
	return srv
}

func TestPerpMarks_readsMarkPxBySymbolName(t *testing.T) {
	var hits atomic.Int32
	c := NewPerpClient(fixtureServer(t, &hits).URL)
	marks, err := c.Marks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	want := map[string]string{"NVDA": "156.26", "TSLA": "422.39", "GOOGL": "296.99", "AAPL": "352.03", "AMZN": "262.09", "META": "646.9", "MSFT": "476.3", "SPCX": "136.34"}
	if len(marks) != len(want) {
		t.Fatalf("got %d symbols, want %d", len(marks), len(want))
	}
	for sym, price := range want {
		if got := marks[sym].Price; got == nil || got.FloatString(2) != fmtTwo(price) {
			t.Errorf("%s = %v, want %s", sym, got, price)
		}
	}
}

func fmtTwo(s string) string {
	if len(s) >= 3 && s[len(s)-2] == '.' {
		return s + "0"
	}
	return s
}

func TestPerpMarks_cachesForThirtySeconds(t *testing.T) {
	var hits atomic.Int32
	c := NewPerpClient(fixtureServer(t, &hits).URL)
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c.now = func() time.Time { return now }
	for range 3 {
		if _, err := c.Marks(context.Background()); err != nil {
			t.Fatal(err)
		}
	}
	if hits.Load() != 1 {
		t.Fatalf("hits = %d, want 1 within the cache time", hits.Load())
	}
	now = now.Add(31 * time.Second)
	if _, err := c.Marks(context.Background()); err != nil {
		t.Fatal(err)
	}
	if hits.Load() != 2 {
		t.Fatalf("hits = %d, want 2 after the cache time", hits.Load())
	}
}

func TestPerpMarks_ageIsTheTimeSinceTheFetch(t *testing.T) {
	var hits atomic.Int32
	c := NewPerpClient(fixtureServer(t, &hits).URL)
	now := time.Date(2026, 12, 5, 12, 0, 0, 0, time.UTC)
	c.now = func() time.Time { return now }
	first, _ := c.Marks(context.Background())
	if first["NVDA"].Age != 0 {
		t.Errorf("age at the fetch = %v", first["NVDA"].Age)
	}
	now = now.Add(17 * time.Second)
	later, _ := c.Marks(context.Background())
	if later["NVDA"].Age != 17*time.Second || hits.Load() != 1 {
		t.Errorf("cached age = %v, hits %d", later["NVDA"].Age, hits.Load())
	}
}

func TestPerpMarks_badAnswersAreErrorsOrSkipped(t *testing.T) {
	cases := map[string]string{
		"not json":  `nope`,
		"wrong len": `[{"universe":[]}]`,
	}
	for name, body := range cases {
		srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(body)) }))
		if _, err := NewPerpClient(srv.URL).Marks(context.Background()); err == nil {
			t.Errorf("%s: want an error", name)
		}
		srv.Close()
	}
	// A null, empty, zero or negative markPx leaves that stock out; the others stay.
	odd := `[{"universe":[{"name":"xyz:NVDA"},{"name":"xyz:TSLA"},{"name":"xyz:AAPL"},{"name":"xyz:META"},{"name":"xyz:MSFT"}]},
	  [{"markPx":null},{"markPx":""},{"markPx":"0"},{"markPx":"-3"},{"markPx":"12.5"}]]`
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { _, _ = w.Write([]byte(odd)) }))
	defer srv.Close()
	marks, err := NewPerpClient(srv.URL).Marks(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if len(marks) != 1 || marks["MSFT"].Price == nil {
		t.Fatalf("marks = %v, want only MSFT", marks)
	}
}

func TestPerpMarks_non200IsAnError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusForbidden) }))
	defer srv.Close()
	if _, err := NewPerpClient(srv.URL).Marks(context.Background()); err == nil {
		t.Fatal("want an error on 403")
	}
}

func TestPerpURL_overrideOnlyInFork(t *testing.T) {
	if got := PerpURL(true, "http://127.0.0.1:9"); got != "http://127.0.0.1:9" {
		t.Errorf("fork with override = %q", got)
	}
	if got := PerpURL(true, ""); got != DefaultPerpURL {
		t.Errorf("fork without override = %q", got)
	}
	if got := PerpURL(false, "http://127.0.0.1:9"); got != DefaultPerpURL {
		t.Errorf("mainnet must ignore the override, got %q", got)
	}
}

func TestParsePrice_refusesExponentAndHugeText(t *testing.T) {
	for _, s := range []string{"1e9999999", "-1", "0", "0.0", "", "abc", "1.2.3", "12345678901234567890"} {
		if _, ok := parsePrice(s); ok {
			t.Errorf("%q accepted", s)
		}
	}
	if p, ok := parsePrice("156.26"); !ok || p.FloatString(2) != "156.26" {
		t.Error("156.26 refused")
	}
}

func TestPerpMarks_aSilentServerEndsAtTheTimeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(http.ResponseWriter, *http.Request) { <-release }))
	defer srv.Close()
	defer close(release)
	c := NewPerpClient(srv.URL)
	if c.http.Timeout != perpCallTimeout || perpCallTimeout > 10*time.Second {
		t.Fatalf("timeout = %v, want the named %v", c.http.Timeout, perpCallTimeout)
	}
	c.http.Timeout = 100 * time.Millisecond // same client, shorter limit, so the test is fast
	start := time.Now()
	if _, err := c.Marks(context.Background()); err == nil {
		t.Fatal("a silent server must be an error")
	}
	if time.Since(start) > 3*time.Second {
		t.Errorf("the call took %v", time.Since(start))
	}
}
