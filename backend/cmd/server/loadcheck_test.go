package main

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"math/big"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loadcheck"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/server"
)

// The deploy load check (scripts/load-check.sh). It runs the server's own RPC wiring (newRPCClient: the node guard, batching, the pacer, the node list) and its
// API handler against stub nodes that answer 429 above a rate, on this computer only. It is skipped unless TUTELA_LOADCHECK=1 (it takes about two and a half minutes).
//
//	Phase A: 20 loan-page loads in 10 s (each asks /api/loan and /api/guard at once) and 5 slider drags on the estimate (3 requests each).
//	Phase B: a 429 burst on every node for 5 s, then reads of the guard (every 2 s for 30 s, then every 10 s) up to 2 minutes.
//
// Settings: TUTELA_LOADCHECK_LIMIT (stub limit a second, default 25), _LATENCY (for example 50-100, in ms; default 0), _NODES (1 or 2, default 2),
// _VARIANT (the name of the run), _OUT (the folder of the report).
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
	nodeCount, _ := strconv.Atoi(os.Getenv("TUTELA_LOADCHECK_NODES"))
	if nodeCount != 1 && nodeCount != 3 {
		nodeCount = 2
	}
	var latMin, latMax time.Duration
	if lat := os.Getenv("TUTELA_LOADCHECK_LATENCY"); lat != "" {
		lo, hi, _ := strings.Cut(lat, "-")
		a, _ := strconv.Atoi(lo)
		b, _ := strconv.Atoi(hi)
		latMin, latMax = time.Duration(a)*time.Millisecond, time.Duration(max(a, b))*time.Millisecond
	}
	pageCount, _ := strconv.Atoi(os.Getenv("TUTELA_LOADCHECK_PAGES"))
	if pageCount <= 0 {
		pageCount = 20
	}
	dragCount := max(1, pageCount/4)
	skipB := os.Getenv("TUTELA_LOADCHECK_PHASEB") == "0"
	slotErrors := &lineCounter{needle: "request slot"}
	log.SetOutput(slotErrors)
	defer log.SetOutput(os.Stderr)
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Guard = common.HexToAddress("0xa1")
	cfg.Mode = config.ModeMainnet // the mainnet read deadline (8 s) and rules
	names := loan.SelectorNames(cfg.GuardABI)
	var stubs []*loadcheck.Node
	var urls []string
	for i := 0; i < nodeCount; i++ {
		n := loadcheck.NewNode([]string{"first", "backup", "public"}[i], limit, names)
		n.LatencyMin, n.LatencyMax = latMin, latMax
		s := httptest.NewServer(n)
		defer s.Close()
		stubs, urls = append(stubs, n), append(urls, s.URL)
	}

	burst := nodeguard.DefaultBurst
	if b, _ := strconv.Atoi(os.Getenv("TUTELA_LOADCHECK_BURST")); b > 0 {
		burst = b
	}
	pacers := nodeguard.NewRegistry(burst, nodeguard.DefaultPaceWait)
	client, err := newRPCClient(context.Background(), urls, cfg, pacers)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	// The log index's own traffic: once a second a block number and a log query on the log node (the first node's address), through the same bucket.
	var logRequests, logFailures, logPasses atomic.Int32
	var logSlowest atomic.Int64
	if os.Getenv("TUTELA_LOADCHECK_NO_LOGINDEX") != "1" {
		logAt := 0 // the log index uses the first node's address; with three nodes, the third (the public node, as in the real list)
		if nodeCount == 3 {
			logAt = 2
		}
		logNode, err := dialLogNode(context.Background(), urls[logAt], pacers)
		if err != nil {
			t.Fatal(err)
		}
		stopLog := make(chan struct{})
		logDone := make(chan struct{})
		go func() {
			defer close(logDone)
			tick := time.NewTicker(time.Second)
			defer tick.Stop()
			for {
				select {
				case <-stopLog:
					return
				case <-tick.C:
					logPasses.Add(1)
					began := time.Now()
					ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
					_, err1 := logNode.BlockNumber(ctx)
					_, err2 := logNode.FilterLogs(ctx, ethereum.FilterQuery{FromBlock: big.NewInt(1), ToBlock: big.NewInt(10)})
					cancel()
					if took := int64(time.Since(began)); took > logSlowest.Load() {
						logSlowest.Store(took)
					}
					logRequests.Add(2)
					if err1 != nil || err2 != nil {
						logFailures.Add(1)
					}
				}
			}
		}()
		defer func() { close(stopLog); <-logDone }()
	}
	api := httptest.NewServer(server.New(cfg, loan.NewReader(client, cfg)))
	defer api.Close()
	// Each visitor is a different borrower (TUTELA_LOADCHECK_ONE_ADDRESS=1 gives them all one address, which lets the guard share their reads: kinder than real).
	whoIs := func(k int) string {
		if os.Getenv("TUTELA_LOADCHECK_ONE_ADDRESS") == "1" {
			k = 0
		}
		return fmt.Sprintf("0x%040x", 0xb0b000+k)
	}
	who := whoIs(0)

	type result struct {
		route  string
		status int
		took   time.Duration
	}
	var mu sync.Mutex
	get := func(route string) result {
		begun := time.Now()
		resp, err := http.Get(api.URL + route)
		status := 0
		if err == nil {
			_, _ = io.Copy(io.Discard, resp.Body)
			_ = resp.Body.Close()
			status = resp.StatusCode
		}
		return result{route: strings.SplitN(strings.TrimPrefix(route, "/api/"), "/", 2)[0], status: status, took: time.Since(begun)}
	}

	// ---- Phase A
	began := time.Now()
	var wg sync.WaitGroup
	var pages []result   // one entry per page load: its slowest read; status is 200 only when both reads were 200
	var drags [][]result // the three estimates of each drag, in order
	var allA []result
	drags = make([][]result, dragCount)
	for i := 0; i < pageCount; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Duration(i) * 10 * time.Second / time.Duration(pageCount))
			var inner sync.WaitGroup
			rs := make([]result, 2)
			visitor := whoIs(i + 1)
			for k, route := range []string{"/api/loan/" + visitor, "/api/guard/" + visitor} {
				inner.Add(1)
				go func() { defer inner.Done(); rs[k] = get(route) }()
			}
			inner.Wait()
			page := result{route: "page", status: 200, took: max(rs[0].took, rs[1].took)}
			for _, r := range rs {
				if r.status != 200 {
					page.status = r.status
				}
			}
			mu.Lock()
			pages, allA = append(pages, page), append(allA, rs...)
			mu.Unlock()
		}()
	}
	for d := 0; d < dragCount; d++ { // a slider drag: three estimates after the debounce, 400 ms apart, each for another trigger
		wg.Add(1)
		go func() {
			defer wg.Done()
			time.Sleep(time.Second + time.Duration(d)*8*time.Second/time.Duration(dragCount))
			for k := 0; k < 3; k++ {
				trigger := strconv.FormatInt(1_150_000_000_000_000_000+int64(10*k+d)*1_000_000_000_000_000, 10)
				r := get("/api/estimate/" + whoIs(1000+d) + "?reserve=5&trigger=" + trigger + "&target=1300000000000000000")
				mu.Lock()
				drags[d], allA = append(drags[d], r), append(allA, r)
				mu.Unlock()
				time.Sleep(400 * time.Millisecond)
			}
		}()
	}
	wg.Wait()
	phaseA := time.Since(began)
	var aStats []loadcheck.Stats
	var aOver []int
	for _, n := range stubs {
		aStats, aOver = append(aStats, n.Stats()), append(aOver, n.OverLimit())
	}

	phaseASlotErrors := slotErrors.count()
	// ---- Phase B
	for _, n := range stubs {
		n.Reset()
		n.Force429.Store(true)
	}
	burstEnds := time.Now().Add(5 * time.Second)
	go func() {
		time.Sleep(time.Until(burstEnds))
		for _, n := range stubs {
			n.Force429.Store(false)
		}
	}()
	type step struct {
		At     string `json:"at"`
		Status int    `json:"status"`
		Banner string `json:"banner"`
	}
	var steps []step
	bStart := time.Now()
	failingSince := time.Duration(-1)
	recovered := time.Duration(-1)
	for at := time.Duration(0); !skipB && at <= 2*time.Minute; {
		time.Sleep(time.Until(bStart.Add(at)))
		r := get("/api/guard/" + who)
		now := time.Since(bStart)
		banner := "none"
		if r.status == http.StatusOK {
			failingSince = -1
		} else {
			if failingSince < 0 {
				failingSince = now
			}
			switch since := now - failingSince; {
			case since >= 2*time.Minute:
				banner = "warning"
			case since >= 30*time.Second:
				banner = "updating line"
			default:
				banner = "quiet (nothing shown)"
			}
		}
		if r.status == http.StatusOK && recovered < 0 {
			recovered = now
		}
		steps = append(steps, step{At: now.Round(100 * time.Millisecond).String(), Status: r.status, Banner: banner})
		if at < 30*time.Second {
			at += 2 * time.Second
		} else {
			at += 10 * time.Second
		}
	}
	burstLen := 5 * time.Second
	var bStats []loadcheck.Stats
	var bOver []int
	for _, n := range stubs {
		bStats, bOver = append(bStats, n.Stats()), append(bOver, n.OverLimit())
	}

	// ---- Report and the pass mark
	count := func(rs []result, ok func(result) bool) int {
		c := 0
		for _, r := range rs {
			if ok(r) {
				c++
			}
		}
		return c
	}
	pageErrors := count(pages, func(r result) bool { return r.status != 200 })
	pagesOK := count(pages, func(r result) bool { return r.status == 200 && r.took <= 8*time.Second })
	var slowest, median time.Duration
	var took []time.Duration
	for _, p := range pages {
		slowest = max(slowest, p.took)
		took = append(took, p.took)
	}
	sort.Slice(took, func(i, j int) bool { return took[i] < took[j] })
	if len(took) > 0 {
		median = took[len(took)/2]
	}
	dragsOK := 0
	for _, d := range drags {
		if len(d) == 3 && d[2].status == 200 {
			dragsOK++
		}
	}
	statusCounts := map[string]map[int]int{}
	for _, r := range allA {
		if statusCounts[r.route] == nil {
			statusCounts[r.route] = map[int]int{}
		}
		statusCounts[r.route][r.status]++
	}
	nodeReport := func(stats []loadcheck.Stats, over []int, secs float64) map[string]any {
		out := map[string]any{}
		for i, s := range stats {
			peak := 0
			for _, c := range s.PerSecond {
				peak = max(peak, c)
			}
			out[stubs[i].Name] = map[string]any{"httpRequests": s.Requests, "rpcCalls": s.SubCalls, "peakRequestsPerSecond": peak,
				"avgRequestsPerSecond": fmt.Sprintf("%.1f", float64(s.Requests)/secs), "answers429": s.Throttled, "answers429OverTheLimit": over[i]}
		}
		return out
	}
	steadyOver := 0
	for _, n := range bOver {
		steadyOver += n
	}
	if skipB {
		recovered = 0
	}
	afterBurst := time.Duration(-1)
	if recovered >= 0 {
		afterBurst = recovered - burstLen
	}
	report := map[string]any{
		"variant": variant, "stubLimitPerSecond": limit, "nodes": nodeCount, "latencyMs": os.Getenv("TUTELA_LOADCHECK_LATENCY"),
		"phaseA.nodes": nodeReport(aStats, aOver, phaseA.Seconds()), "phaseA.api": statusCounts,
		"pages": pageCount, "drags": dragCount, "phaseA.slotErrorsInTheServerLog": phaseASlotErrors, "phaseA.pagesWithAnError": pageErrors,
		"phaseA.pagesOk(within 8 s, no error)": pagesOK, "phaseA.slowestPage": slowest.Round(time.Millisecond).String(), "phaseA.medianPage": median.Round(time.Millisecond).String(),
		"logIndex.requestsAskedByTheTest": logRequests.Load(), "logIndex.passes": logPasses.Load(), "logIndex.passesWithAFailure": logFailures.Load(), "logIndex.slowestPass": time.Duration(logSlowest.Load()).Round(time.Millisecond).String(),
		"phaseA.dragsEndingWithAnEstimate": dragsOK,
		"phaseB.nodes":                     nodeReport(bStats, bOver, time.Since(bStart).Seconds()), "phaseB.steps": steps,
		"phaseB.recoveredAfterTheBurstEnded": afterBurst.Round(100 * time.Millisecond).String(),
		"pass.pages20of20":                   pagesOK == 20, "pass.everyDragEnds": dragsOK == 5,
		"pass.no429AfterTheBurst": steadyOver == 0, "pass.recoveryWithin20s": afterBurst >= 0 && afterBurst <= 20*time.Second,
	}
	body, _ := json.MarshalIndent(report, "", "  ")
	t.Logf("\n%s", body)
	if dir := os.Getenv("TUTELA_LOADCHECK_OUT"); dir != "" {
		_ = os.MkdirAll(dir, 0o755)
		_ = os.WriteFile(filepath.Join(dir, "loadcheck-"+variant+".json"), body, 0o644)
	}
}

// lineCounter counts the log lines that hold a text.
type lineCounter struct {
	mu     sync.Mutex
	needle string
	n      int
}

func (c *lineCounter) Write(p []byte) (int, error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.n += strings.Count(string(p), c.needle)
	return len(p), nil
}

func (c *lineCounter) count() int {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.n
}
