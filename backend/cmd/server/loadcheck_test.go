package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loadcheck"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

// The deploy load check (scripts/load-check.sh). It runs the server's own RPC wiring (newRPCClient: the node guard, the node list) and its API handler against two
// stub nodes that answer 429 above a rate, on this computer only. It is skipped unless TUTELA_LOADCHECK=1, because it takes about two and a half minutes.
//
//	Phase A: 20 loan-page loads in 10 s (each asks /api/loan and /api/guard at once) and 5 slider drags on the estimate (3 requests each after the page's debounce).
//	Phase B: a 429 burst on both nodes for 5 s, then 2 minutes of steady reads of the guard every 10 s: do the reads recover, and when does the stale banner clear.
func TestLoadCheck(t *testing.T) {
	if os.Getenv("TUTELA_LOADCHECK") != "1" {
		t.Skip("the load check runs with scripts/load-check.sh (TUTELA_LOADCHECK=1)")
	}
	limit, _ := strconv.Atoi(os.Getenv("TUTELA_LOADCHECK_LIMIT"))
	if limit <= 0 {
		limit = 25
	}
	variant := os.Getenv("TUTELA_LOADCHECK_VARIANT")
	if variant == "" {
		variant = "run"
	}
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Guard = common.HexToAddress("0xa1")
	cfg.Mode = config.ModeMainnet // the mainnet read deadline (8 s) and rules
	names := loan.SelectorNames(cfg.GuardABI)
	first, backup := loadcheck.NewNode("first", limit, names), loadcheck.NewNode("backup", limit, names)
	srvFirst, srvBackup := httptest.NewServer(first), httptest.NewServer(backup)
	defer srvFirst.Close()
	defer srvBackup.Close()

	ctx := context.Background()
	client, err := newRPCClient(ctx, []string{srvFirst.URL, srvBackup.URL}, cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	api := httptest.NewServer(server.New(cfg, loan.NewReader(client, cfg)))
	defer api.Close()
	who := "0x00000000000000000000000000000000000b0b02"

	type result struct {
		route  string
		status int
		at     time.Duration
	}
	var mu sync.Mutex
	var results []result
	routeName := func(route string) string {
		switch {
		case len(route) > 9 && route[:9] == "/api/loan":
			return "loan"
		case len(route) > 10 && route[:10] == "/api/guard":
			return "guard"
		default:
			return "estimate"
		}
	}

	get := func(started time.Time, route string) int {
		resp, err := http.Get(api.URL + route)
		status := 0
		if err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			status = resp.StatusCode
		}
		mu.Lock()
		results = append(results, result{route: routeName(route), status: status, at: time.Since(started)})
		mu.Unlock()
		return status
	}
	// ---- Phase A
	started := time.Now()
	var wg sync.WaitGroup
	for i := 0; i < 20; i++ { // a page load every half second: its server-side reads of the loan and the guard together
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Duration(i) * 500 * time.Millisecond)
			var inner sync.WaitGroup
			for _, route := range []string{"/api/loan/" + who, "/api/guard/" + who} {
				inner.Add(1)
				go func() { defer inner.Done(); get(started, route) }()
			}
			inner.Wait()
		}()
	}
	for d := 0; d < 5; d++ { // a slider drag: three estimates after the debounce, 400 ms apart, each for another trigger
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Duration(1+2*d) * time.Second)
			for k := 0; k < 3; k++ {
				trigger := strconv.FormatInt(1_150_000_000_000_000_000+int64(10*k+d)*1_000_000_000_000_000, 10)
				get(started, "/api/estimate/"+who+"?reserve=5&trigger="+trigger+"&target=1300000000000000000")
				time.Sleep(400 * time.Millisecond)
			}
		}()
	}
	wg.Wait()
	phaseA := time.Since(started)
	aFirst, aBackup := first.Stats(), backup.Stats()
	mu.Lock()
	aResults := append([]result(nil), results...)
	results = nil
	mu.Unlock()

	// ---- Phase B
	first.Reset()
	backup.Reset()
	first.Force429.Store(true)
	backup.Force429.Store(true)
	burstEnds := time.Now().Add(5 * time.Second)
	go func() {
		time.Sleep(time.Until(burstEnds))
		first.Force429.Store(false)
		backup.Force429.Store(false)
	}()
	bStart := time.Now()
	type step struct {
		At     string `json:"at"`
		Status int    `json:"status"`
		Banner string `json:"banner"`
	}
	var steps []step
	var failingSince time.Duration = -1
	for i := 0; i <= 12; i++ { // a read every 10 s for 2 minutes, the first inside the burst
		if i > 0 {
			time.Sleep(time.Until(bStart.Add(time.Duration(i) * 10 * time.Second)))
		}
		status := get(bStart, "/api/guard/"+who)
		at := time.Since(bStart)
		banner := "none"
		if status == http.StatusOK {
			failingSince = -1
		} else {
			if failingSince < 0 {
				failingSince = at
			}
			switch since := at - failingSince; {
			case since >= 2*time.Minute:
				banner = "warning (We cannot check your guard right now...)"
			case since >= 30*time.Second:
				banner = "updating line (Updating. Last checked N seconds ago.)"
			default:
				banner = "quiet (nothing shown)"
			}
		}
		steps = append(steps, step{At: at.Round(time.Second).String(), Status: status, Banner: banner})
	}
	bFirst, bBackup := first.Stats(), backup.Stats()

	// ---- Report
	statusCounts := func(rs []result) map[string]map[int]int {
		out := map[string]map[int]int{}
		for _, r := range rs {
			if out[r.route] == nil {
				out[r.route] = map[int]int{}
			}
			out[r.route][r.status]++
		}
		return out
	}
	peak := func(s loadcheck.Stats) (int, float64) {
		p := 0
		for _, n := range s.PerSecond {
			p = max(p, n)
		}
		return p, 0
	}
	report := map[string]any{"variant": variant, "limitPerSecond": limit}
	for _, n := range []struct {
		name string
		s    loadcheck.Stats
	}{{"A.first", aFirst}, {"A.backup", aBackup}, {"B.first", bFirst}, {"B.backup", bBackup}} {
		p, _ := peak(n.s)
		secs := phaseA.Seconds()
		if n.name[0] == 'B' {
			secs = time.Since(bStart).Seconds()
		}
		report[n.name] = map[string]any{
			"httpRequests": n.s.Requests, "rpcCalls": n.s.SubCalls, "throttled429": n.s.Throttled, "peakRequestsPerSecond": p,
			"avgRequestsPerSecond": fmt.Sprintf("%.1f", float64(n.s.Requests)/secs), "avgRpcCallsPerSecond": fmt.Sprintf("%.1f", float64(n.s.SubCalls)/secs),
		}
	}
	report["phaseA.api"] = statusCounts(aResults)
	report["phaseB.steps"] = steps
	recovered := time.Duration(-1)
	for _, s := range steps {
		if s.Status == http.StatusOK {
			d, _ := time.ParseDuration(s.At)
			recovered = d
			break
		}
	}
	report["phaseB.firstGoodRead"] = recovered.String()
	body, _ := json.MarshalIndent(report, "", "  ")
	t.Logf("\n%s", body)
	if dir := os.Getenv("TUTELA_LOADCHECK_OUT"); dir != "" {
		_ = os.MkdirAll(dir, 0o755)
		_ = os.WriteFile(filepath.Join(dir, "loadcheck-"+variant+".json"), body, 0o644)
		var methods []string
		for m, n := range aFirst.ByMethod {
			methods = append(methods, fmt.Sprintf("%6d  %s", n, m))
		}
		sort.Sort(sort.Reverse(sort.StringSlice(methods)))
		_ = os.WriteFile(filepath.Join(dir, "loadcheck-"+variant+"-first-node-methods.txt"), []byte(fmt.Sprintln(methods)), 0o644)
	}
}
