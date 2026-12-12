package loan

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/nodeguard"
)

// count runs one read against the scripted node and returns how many requests reached it.
func (n *guardNode) count(t *testing.T, run func(*Reader) error) int {
	t.Helper()
	return n.countAll(t, nil, run)
}

// countAll runs the reads one after another on one reader; wrap, when set, puts a layer between the client and the node (the guard the server runs).
func (n *guardNode) countAll(t *testing.T, wrap func(http.RoundTripper) http.RoundTripper, runs ...func(*Reader) error) int {
	t.Helper()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Guard = common.HexToAddress("0xa1")
	names := map[string]string{}
	for _, a := range []abi.ABI{cfg.GuardABI, SpokeABI, positionsABI, guardReadABI, blockNumberABI} {
		for _, m := range a.Methods {
			names[string(m.ID)] = m.RawName
		}
	}
	head, _ := json.Marshal(&types.Header{Number: big.NewInt(100), Difficulty: new(big.Int), Time: 1_800_000_000})
	n.calls = map[string]int{}
	n.totalCalls = 0
	var mu sync.Mutex
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		n.totalCalls++
		part := `"result":` + string(head)
		if req.Method == "eth_call" {
			var call struct{ To, Data, Input string }
			_ = json.Unmarshal(req.Params[0], &call)
			data := common.FromHex(call.Input + call.Data)
			if strings.EqualFold(call.To, nodeguard.Multicall3) && n.multicallDown {
				mu.Unlock()
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32000,"message":"node down"}}`))
				return
			}
			if strings.EqualFold(call.To, nodeguard.Multicall3) {
				// Multicall3.aggregate3: every call answered by the same script, one result each, a refusal as success=false with its data.
				args, err := multicallABI.Methods["aggregate3"].Inputs.Unpack(data[4:])
				if err != nil {
					t.Errorf("bad multicall calldata: %v", err)
				}
				subs := *abi.ConvertType(args[0], new([]stubSub)).(*[]stubSub)
				results := make([]stubSubResult, len(subs))
				for i, sc := range subs {
					subName := names[string(sc.CallData[:4])]
					if subName == "" {
						t.Errorf("a batched call the test does not know: %x", sc.CallData[:4])
					}
					n.calls[subName]++
					words, refused := n.answer(subName, sc.CallData[4:])
					if refused {
						results[i] = stubSubResult{Success: false, ReturnData: n.refusal}
						continue
					}
					var rb []byte
					for _, v := range words {
						rb = append(rb, common.LeftPadBytes(v.Bytes(), 32)...)
					}
					results[i] = stubSubResult{Success: true, ReturnData: rb}
				}
				out, _ := multicallABI.Methods["aggregate3"].Outputs.Pack(results)
				mu.Unlock()
				_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":"0x` + hex.EncodeToString(out) + `"}`))
				return
			}
			name := names[string(data[:4])]
			n.calls[name]++
			words, refused := n.answer(name, data[4:])
			mu.Unlock()
			part = `"error":{"code":3,"message":"execution reverted","data":"0x` + hex.EncodeToString(n.refusal) + `"}`
			if !refused {
				var b strings.Builder
				for _, v := range words {
					b.WriteString(hex.EncodeToString(common.LeftPadBytes(v.Bytes(), 32)))
				}
				part = `"result":"0x` + b.String() + `"`
			}
		} else {
			mu.Unlock()
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,` + part + `}`))
	}))
	t.Cleanup(srv.Close)
	hc := &http.Client{}
	if wrap != nil {
		hc.Transport = wrap(http.DefaultTransport)
	}
	client, err := rpc.DialOptions(context.Background(), srv.URL, rpc.WithHTTPClient(hc))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	r := NewReader(client, cfg)
	for _, run := range runs {
		if err := run(r); err != nil {
			t.Fatal(err)
		}
	}
	return n.totalCalls
}

// Node calls for each read the page makes, from a counting stub with one loan (10 NVDAc, 1000 USDC of debt, a rule at 1.15 to 1.25).
// The numbers are what the node sees; the test pins them so a change in the load is a decision, not an accident.
func TestNodeCalls_perRead(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	ctx := context.Background()
	node := func() *guardNode { return &guardNode{sliceCap: 5_000_000, healthE2: 130} }
	got := map[string]int{
		"guard read (loan page, and each poll)": node().count(t, func(r *Reader) error { _, err := r.ReadPageGuard(ctx, who); return err }),
		"keeper's guard read":                   node().count(t, func(r *Reader) error { _, err := r.ReadGuard(ctx, who); return err }),
		"estimate (one slider position)": node().count(t, func(r *Reader) error {
			_, err := r.ReadEstimate(ctx, who, 5, big.NewInt(1_150_000_000_000_000_000), big.NewInt(1_250_000_000_000_000_000), nil)
			return err
		}),
		"weekend read (node part)":        node().count(t, func(r *Reader) error { _, err := r.ReadInputs(ctx, who); return err }),
		"health page (one address)":       node().count(t, func(r *Reader) error { _, err := r.ReadHealth(ctx, who); return err }),
		"after: withdraw check":           node().count(t, func(r *Reader) error { _, err := r.ReadAfter(ctx, who, ActionWithdraw, 5, big.NewInt(1)); return err }),
		"after: borrow check, no deposit": node().count(t, func(r *Reader) error { _, err := r.ReadBorrowAfter(ctx, who, big.NewInt(1), nil); return err }),
		"after: borrow check with a deposit": node().count(t, func(r *Reader) error {
			_, err := r.ReadBorrowAfter(ctx, who, big.NewInt(1), &Deposit{ReserveID: 5, Amount: big.NewInt(1)})
			return err
		}),
	}
	for name, n := range got {
		t.Logf("node calls: %-42s %d", name, n)
	}
	want := map[string]int{
		"guard read (loan page, and each poll)": 54,
		"keeper's guard read":                   53,
		"estimate (one slider position)":        12, // its loan inputs are the weekend read's batches
		"weekend read (node part)":              2,  // Multicall3 batches; a third when the loan uses collateral
		"health page (one address)":             16, // the guard's rule goes in the account data's batch
		"after: withdraw check":                 15,
		"after: borrow check, no deposit":       15,
		"after: borrow check with a deposit":    19,
	}
	for name, n := range want {
		if got[name] != n {
			t.Errorf("%s: %d calls, want %d", name, got[name], n)
		}
	}
}

// A slider drag, after the page's 400 ms debounce, sends about one to three estimates. Through the server's guard, three estimates cost a small fixed
// number of node calls, not three times one: the prices, the feeds and the pool fee are shared for 2 s, and only what is about this borrower is read again.
func TestNodeCalls_anEstimateBurst_hasASmallFixedMaximum(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	estimate := func(r *Reader) error {
		_, err := r.ReadEstimate(context.Background(), who, 5, big.NewInt(1_150_000_000_000_000_000), big.NewInt(1_250_000_000_000_000_000), nil)
		return err
	}
	guarded := func(next http.RoundTripper) http.RoundTripper {
		return nodeguard.New(next, nodeguard.Options{CacheTTL: 2 * time.Second, IsMarketRead: IsMarketCall})
	}
	one := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).count(t, estimate)
	three := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).countAll(t, guarded, estimate, estimate, estimate)
	threeNoGuard := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).countAll(t, nil, estimate, estimate, estimate)
	t.Logf("estimate: one %d calls; three without the guard %d; three through the guard %d", one, threeNoGuard, three)
	if threeNoGuard != 3*one {
		t.Fatalf("three estimates without the guard: %d, want %d", threeNoGuard, 3*one)
	}
	if three >= threeNoGuard {
		t.Errorf("the guard saved nothing: %d calls for three estimates, %d without it", three, threeNoGuard)
	}
	if three > one {
		t.Errorf("three estimates through the guard: %d node calls, want at most one estimate's %d", three, one)
	}
}

// The 1.40 check and every pre-send read always reach the node: two checks in a row cost twice one, also through the guard.
func TestNodeCalls_theChecks_areNeverServedFromKeptAnswers(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	check := func(r *Reader) error {
		_, err := r.ReadBorrowAfter(context.Background(), who, big.NewInt(1), &Deposit{ReserveID: 5, Amount: big.NewInt(1)})
		return err
	}
	withdraw := func(r *Reader) error {
		_, err := r.ReadAfter(context.Background(), who, ActionWithdraw, 5, big.NewInt(1))
		return err
	}
	guarded := func(next http.RoundTripper) http.RoundTripper {
		return nodeguard.New(next, nodeguard.Options{CacheTTL: 2 * time.Second, IsMarketRead: IsMarketCall})
	}
	for name, run := range map[string]func(*Reader) error{"borrow check": check, "withdraw check": withdraw} {
		one := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).count(t, run)
		two := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).countAll(t, guarded, run, run)
		if two != 2*one {
			t.Errorf("%s: %d node calls for two checks through the guard, want %d", name, two, 2*one)
		}
	}
}

// The check an open loan tab makes every 5 s: ONE node request (one aggregate3 at "latest"), its figures from the block that call ran at.
// The page's cost cap is two requests for one 5 s poll; a full guard read costs about ten.
func TestNodeCalls_theGuardCheck_isOneRequestAtOneBlock(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	var c GuardCheck
	n := &guardNode{sliceCap: 5_000_000, healthE2: 130}
	calls := n.count(t, func(r *Reader) error { v, err := r.ReadGuardCheck(context.Background(), who); c = v; return err })
	if calls != 1 {
		t.Errorf("guard check: %d node requests, want 1", calls)
	}
	if c.Block != 100 || !c.HasLoan || c.DebtUnits.Cmp(big.NewInt(1_000_000_000)) != 0 || c.HealthFactor.Cmp(new(big.Int).Mul(big.NewInt(130), big.NewInt(1e16))) != 0 {
		t.Errorf("check %+v", c)
	}
	noLoan := &guardNode{noLoan: true}
	if calls := noLoan.count(t, func(r *Reader) error { v, err := r.ReadGuardCheck(context.Background(), who); c = v; return err }); calls != 1 || c.HasLoan || c.HealthFactor != nil {
		t.Errorf("no loan: %d requests, check %+v", calls, c)
	}
	down := &guardNode{multicallDown: true}
	cfgErr := false
	down.countAll(t, nil, func(r *Reader) error {
		_, err := r.ReadGuardCheck(context.Background(), who)
		cfgErr = err != nil
		return nil
	})
	if !cfgErr {
		t.Error("a failed batch must fail the check: no figures from nowhere")
	}
}

type stubSub struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}
type stubSubResult struct {
	Success    bool
	ReturnData []byte
}

// With Multicall3 batching in front of the node, the guard read costs a handful of node calls, and gives the same answer as without it.
func TestNodeCalls_batched_theGuardReadAndTheEstimateCostAHandful_withTheSameAnswers(t *testing.T) {
	who := common.HexToAddress("0xb0b")
	ctx := context.Background()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	batched := func(next http.RoundTripper) http.RoundTripper {
		return nodeguard.New(next, nodeguard.Options{Batch: &nodeguard.BatchOptions{Window: 3 * time.Millisecond, Batchable: NewBatchable(cfg.GuardABI)}})
	}
	for _, c := range []struct {
		name string
		node func() *guardNode
		max  int
	}{
		{"healthy loan", func() *guardNode { return &guardNode{sliceCap: 5_000_000, healthE2: 130} }, 10},
		{"under the trigger, waiting", func() *guardNode {
			return &guardNode{sliceCap: 5_000_000, healthE2: 110, refusal: revertData("InCooldown(uint256)", 1_800_000_500)}
		}, 11},
	} {
		t.Run(c.name, func(t *testing.T) {
			var plain, viaBatch GuardView
			plainCalls := c.node().countAll(t, nil, func(r *Reader) error { v, err := r.ReadPageGuard(ctx, who); plain = v; return err })
			batchedCalls := c.node().countAll(t, batched, func(r *Reader) error { v, err := r.ReadPageGuard(ctx, who); viaBatch = v; return err })
			t.Logf("guard read: %d node calls without batching, %d with", plainCalls, batchedCalls)
			if !reflect.DeepEqual(plain, viaBatch) {
				t.Errorf("batched and unbatched answers differ:\n%+v\n%+v", plain, viaBatch)
			}
			if batchedCalls > c.max {
				t.Errorf("batched guard read: %d node calls, want at most %d (unbatched %d)", batchedCalls, c.max, plainCalls)
			}
		})
	}
	var plainEst, batchedEst EstimateView
	est := func(dst *EstimateView) func(*Reader) error {
		return func(r *Reader) error {
			v, err := r.ReadEstimate(ctx, who, 5, big.NewInt(1_150_000_000_000_000_000), big.NewInt(1_250_000_000_000_000_000), nil)
			*dst = v
			return err
		}
	}
	p := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).countAll(t, nil, est(&plainEst))
	b := (&guardNode{sliceCap: 5_000_000, healthE2: 130}).countAll(t, batched, est(&batchedEst))
	t.Logf("estimate: %d node calls without batching, %d with", p, b)
	if !reflect.DeepEqual(plainEst, batchedEst) {
		t.Errorf("batched and unbatched estimates differ")
	}
	if b > 12 {
		t.Errorf("batched estimate: %d node calls, want at most %d (unbatched %d)", b, 12, p)
	}
}
