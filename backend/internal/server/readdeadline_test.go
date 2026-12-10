package server_test

import (
	"context"
	"fmt"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

// hangReader is a fork that never answers: a read returns only when its context ends.
type hangReader struct{ guardReader }

func (hangReader) ReadAfter(ctx context.Context, _ common.Address, _ string, _ int, _ *big.Int) (loan.AfterView, error) {
	<-ctx.Done()
	return loan.AfterView{}, ctx.Err()
}

func (hangReader) ReadPageGuard(ctx context.Context, _ common.Address) (loan.GuardView, error) {
	<-ctx.Done()
	return loan.GuardView{}, ctx.Err()
}

type logSink struct {
	mu    sync.Mutex
	lines []string
}

func (l *logSink) logf(format string, args ...any) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.lines = append(l.lines, strings.TrimSpace(fmt.Sprintf(format, args...)))
}

func (l *logSink) all() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.lines...)
}

const afterPath = "/api/after/0x000000000000000000000000000000000000dEaD?action=repay&reserve=7&amount=5"

// The gate's probe: a fork that never answers, and a caller with a short timeout. The server's own deadline comes first, so the access
// log says 502 (a hung chain), not 499 (a caller that left).
func TestReadDeadline_aHungReadIsLoggedAs502BeforeTheCallerGivesUp(t *testing.T) {
	sink := &logSink{}
	h := server.AccessLog(sink.logf, server.New(deployedCfg(), hangReader{}, server.WithReadDeadline(100*time.Millisecond)))
	srv := httptest.NewServer(h)
	defer srv.Close()
	for _, path := range []string{afterPath, "/api/guard/0x000000000000000000000000000000000000dEaD"} {
		client := &http.Client{Timeout: 2 * time.Second}
		started := time.Now()
		resp, err := client.Get(srv.URL + path)
		if err != nil {
			t.Fatalf("%s: the server did not answer before the caller's timeout: %v", path, err)
		}
		_, _ = io.Copy(io.Discard, resp.Body)
		resp.Body.Close()
		if resp.StatusCode != http.StatusBadGateway {
			t.Errorf("%s: status %d, want 502", path, resp.StatusCode)
		}
		if took := time.Since(started); took > time.Second {
			t.Errorf("%s: answered after %s, want about the 100 ms deadline", path, took)
		}
	}
	for _, l := range sink.all() {
		if strings.HasPrefix(l, "api ") && strings.HasSuffix(l, " 499") {
			t.Errorf("a hung read was logged as 499: %q", l)
		}
	}
}

// A caller that leaves before the deadline is still a 499.
func TestReadDeadline_aCallerThatCancelsEarlyIsStill499(t *testing.T) {
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	req := httptest.NewRequest(http.MethodGet, afterPath, nil).WithContext(ctx)
	rec := httptest.NewRecorder()
	server.New(deployedCfg(), hangReader{}, server.WithReadDeadline(5*time.Second)).ServeHTTP(rec, req)
	if rec.Code != 499 {
		t.Errorf("status %d, want 499", rec.Code)
	}
}

// A read that finishes under the deadline is unchanged.
func TestReadDeadline_aNormalReadIsUnchanged(t *testing.T) {
	r := guardReader{after: loan.AfterView{HasLoan: true, Now: wad("1500000000000000000"), After: wad("1450000000000000000")}}
	code, body := get(t, server.New(deployedCfg(), r, server.WithReadDeadline(5*time.Second)), afterPath)
	if code != http.StatusOK {
		t.Fatalf("code %d: %s", code, body)
	}
}

// The deadline depends on the mode, the same two modes the page uses for its call limit (web/lib/apiClient.ts): on a fork the server's limit is below
// FORK_CALL_TIMEOUT_MS, on mainnet below CALL_TIMEOUT_MS. A hang then ends at the server first, with a deadline (502), not at the caller (499).
func pageLimit(t *testing.T, name string) time.Duration {
	t.Helper()
	src, err := os.ReadFile("../../../web/lib/apiClient.ts")
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile(`\b` + name + `\s*=\s*([0-9_]+)`).FindSubmatch(src)
	if m == nil {
		t.Fatalf("%s not found in web/lib/apiClient.ts", name)
	}
	ms, err := strconv.Atoi(strings.ReplaceAll(string(m[1]), "_", ""))
	if err != nil {
		t.Fatal(err)
	}
	return time.Duration(ms) * time.Millisecond
}

func TestReadDeadline_isBelowThePageServersCallLimitInEachMode(t *testing.T) {
	forkLimit, mainnetLimit := pageLimit(t, "FORK_CALL_TIMEOUT_MS"), pageLimit(t, "CALL_TIMEOUT_MS")
	if got := server.ReadDeadlineFor(config.ModeFork); got >= forkLimit {
		t.Errorf("fork deadline %s is not below the page's fork call limit %s", got, forkLimit)
	}
	if got := server.ReadDeadlineFor(config.ModeMainnet); got >= mainnetLimit {
		t.Errorf("mainnet deadline %s is not below the page's call limit %s", got, mainnetLimit)
	}
	if got := server.ReadDeadlineFor(config.ModeFork); got < 20*time.Second {
		t.Errorf("fork deadline %s is too short for a cold fork read (7 s alone, more with two forks)", got)
	}
	if server.ReadDeadlineFor(config.ModeFork) != 25*time.Second || server.ReadDeadlineFor(config.ModeMainnet) != 8*time.Second {
		t.Errorf("deadlines are fork %s and mainnet %s, want 25 s and 8 s", server.ReadDeadlineFor(config.ModeFork), server.ReadDeadlineFor(config.ModeMainnet))
	}
}

// The server picks its deadline from its own mode: a hung read on a mainnet config ends at the mainnet deadline, long before the fork one.
func TestReadDeadline_aMainnetConfigCutsAHungReadAtTheMainnetDeadline(t *testing.T) {
	cfg := deployedCfg()
	cfg.Mode = config.ModeMainnet
	started := time.Now()
	rec := httptest.NewRecorder()
	server.New(cfg, hangReader{}).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, afterPath, nil))
	took := time.Since(started)
	if rec.Code != http.StatusBadGateway {
		t.Errorf("status %d, want 502", rec.Code)
	}
	if want := server.ReadDeadlineFor(config.ModeMainnet); took < want || took > want+2*time.Second {
		t.Errorf("answered after %s, want about %s", took, want)
	}
}

// The read deadline wraps the whole mux. That is right only while every route is a read: a write that waits for a block on a cold fork
// (10 to 30 s) would be cut at 25 s. This test lists the routes by their source and fails on any route that is not a GET, so a write route
// added later must be given its own rule here first. The stage, protect, arm and keeper writes are separate programs (backend/cmd), not routes.
func TestReadDeadline_coversOnlyGETRoutes(t *testing.T) {
	files, err := os.ReadDir(".")
	if err != nil {
		t.Fatal(err)
	}
	pattern := regexp.MustCompile(`\.Handle(?:Func)?\(\s*"([^"]*)"`)
	var routes []string
	for _, f := range files {
		if f.IsDir() || !strings.HasSuffix(f.Name(), ".go") || strings.HasSuffix(f.Name(), "_test.go") {
			continue
		}
		src, err := os.ReadFile(f.Name())
		if err != nil {
			t.Fatal(err)
		}
		for _, m := range pattern.FindAllSubmatch(src, -1) {
			routes = append(routes, string(m[1]))
		}
	}
	if len(routes) < 7 {
		t.Fatalf("found %d routes, want at least the 7 reads: %q", len(routes), routes)
	}
	for _, r := range routes {
		if !strings.HasPrefix(r, "GET /api/") {
			t.Errorf("route %q is not a GET under /api/: it would get the read deadline", r)
		}
	}
}
