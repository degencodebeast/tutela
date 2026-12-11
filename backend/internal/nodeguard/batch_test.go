package nodeguard_test

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/nodeguard"
)

var testMulticallABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(`[{"type":"function","name":"aggregate3","stateMutability":"payable",
 "inputs":[{"name":"calls","type":"tuple[]","components":[{"name":"target","type":"address"},{"name":"allowFailure","type":"bool"},{"name":"callData","type":"bytes"}]}],
 "outputs":[{"name":"returnData","type":"tuple[]","components":[{"name":"success","type":"bool"},{"name":"returnData","type":"bytes"}]}]}]`))
	if err != nil {
		panic(err)
	}
	return a
}()

type subCall struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}
type subResult struct {
	Success    bool
	ReturnData []byte
}

// batchNode is a node that knows the Multicall3 contract. answer gives the result of one plain call: its return data, or ok=false for a revert.
type batchNode struct {
	mu         sync.Mutex
	upstream   []string        // each request's "to" and, for a batch, the number of calls
	multicall  bool            // the contract exists
	status     int             // when not 0, every batch answers with this HTTP status
	hangHost   map[string]bool // per node host: its batches are accepted and never answered (until the caller gives up)
	hostLimit  map[string]bool // per node host: its batches answer HTTP 200 with the JSON-RPC limit error -32005
	hostBatch  map[string]int  // per node host: the HTTP status its batches answer with (0 or absent: works)
	hostBehind map[string]bool // per node host: a block behind; its batches at a block number answer -32000 "header not found"
	batchHost  []string        // the host of each multicall request
	batchAt    []string        // the block tag of each multicall request
	answer     func(to common.Address, data []byte) (ret []byte, ok bool)
}

func (n *batchNode) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := req.Context().Err(); err != nil { // a real transport gives up when its caller does
		return nil, err
	}
	raw, _ := io.ReadAll(req.Body)
	var r struct {
		ID     json.RawMessage   `json:"id"`
		Method string            `json:"method"`
		Params []json.RawMessage `json:"params"`
	}
	_ = json.Unmarshal(raw, &r)
	var c struct{ To, Input, Data string }
	_ = json.Unmarshal(r.Params[0], &c)
	input := c.Input + c.Data
	reply := func(status int, body string) (*http.Response, error) {
		return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}, Request: req}, nil
	}
	n.mu.Lock()
	hang := n.hangHost[req.URL.Hostname()] && strings.EqualFold(c.To, nodeguard.Multicall3)
	n.mu.Unlock()
	if hang {
		<-req.Context().Done()
		return nil, req.Context().Err()
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	if strings.EqualFold(c.To, nodeguard.Multicall3) {
		data := common.FromHex(input)
		args, err := testMulticallABI.Methods["aggregate3"].Inputs.Unpack(data[4:])
		if err != nil {
			return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"error":{"code":-32000,"message":"bad calldata"}}`)
		}
		calls := *abi.ConvertType(args[0], new([]subCall)).(*[]subCall)
		n.upstream = append(n.upstream, "multicall:"+itoa(len(calls)))
		n.batchHost = append(n.batchHost, req.URL.Hostname())
		var tag string
		_ = json.Unmarshal(r.Params[1], &tag)
		n.batchAt = append(n.batchAt, tag)
		if n.hostLimit[req.URL.Hostname()] {
			return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"error":{"code":-32005,"message":"daily request limit reached"}}`)
		}
		if n.hostBehind[req.URL.Hostname()] && tag != "latest" {
			return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"error":{"code":-32000,"message":"header not found"}}`)
		}
		if st := n.hostBatch[req.URL.Hostname()]; st != 0 {
			return reply(st, "limited")
		}
		if n.status != 0 {
			return reply(n.status, "boom")
		}
		if !n.multicall {
			return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"result":"0x"}`)
		}
		results := make([]subResult, len(calls))
		for i, sc := range calls {
			ret, ok := n.answer(sc.Target, sc.CallData)
			results[i] = subResult{Success: ok, ReturnData: ret}
		}
		out, _ := testMulticallABI.Methods["aggregate3"].Outputs.Pack(results)
		return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"result":"0x`+hex.EncodeToString(out)+`"}`)
	}
	n.upstream = append(n.upstream, "call:"+strings.ToLower(c.To))
	ret, ok := n.answer(common.HexToAddress(c.To), common.FromHex(input))
	if !ok {
		return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"error":{"code":3,"message":"execution reverted","data":"0x`+hex.EncodeToString(ret)+`"}}`)
	}
	return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"result":"0x`+hex.EncodeToString(ret)+`"}`)
}

func (n *batchNode) log() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]string(nil), n.upstream...)
}

// Plain reads are the selectors 0xaaaaaaaa and 0xbbbbbbbb; everything else is not batchable.
func batching(node http.RoundTripper, c *clock) http.RoundTripper {
	return nodeguard.New(node, nodeguard.Options{
		Now: c.now,
		Batch: &nodeguard.BatchOptions{Window: 20 * time.Millisecond, Max: 10, OffFor: time.Minute,
			Batchable: func(_, input string) bool {
				return strings.HasPrefix(input, "0xaaaaaaaa") || strings.HasPrefix(input, "0xbbbbbbbb")
			}},
		Sleep: func(ctx context.Context, d time.Duration) error { return nil },
	})
}

func echoNode() *batchNode {
	return &batchNode{multicall: true, answer: func(to common.Address, data []byte) ([]byte, bool) {
		if len(data) >= 5 && data[4] == 0xff { // a call that reverts, with its reason
			return []byte{0xde, 0xad}, false
		}
		return append(to.Bytes(), data[4:]...), true
	}}
}

func readCall(id int, sel, to, arg string) string {
	return `{"jsonrpc":"2.0","id":` + itoa(id) + `,"method":"eth_call","params":[{"to":"` + to + `","input":"` + sel + arg + `"},"latest"]}`
}

func concurrently(t *testing.T, rt http.RoundTripper, bodies []string) []string {
	t.Helper()
	out := make([]string, len(bodies))
	var wg sync.WaitGroup
	for i, b := range bodies {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, out[i] = do(t, rt, b)
		}()
	}
	wg.Wait()
	return out
}

const t1 = "0x1111111111111111111111111111111111111111"
const t2 = "0x2222222222222222222222222222222222222222"

func TestBatch_readsThatArriveTogether_goAsOneMulticall_eachWithItsOwnAnswerAndId(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	bodies := []string{}
	for i := 0; i < 6; i++ {
		bodies = append(bodies, readCall(10+i, "0xaaaaaaaa", t1, "0"+itoa(i)))
	}
	got := concurrently(t, rt, bodies)
	log := node.log()
	if len(log) != 1 || log[0] != "multicall:6" {
		t.Fatalf("upstream %v, want one multicall of 6", log)
	}
	for i, g := range got {
		if !strings.Contains(g, `"id":`+itoa(10+i)) || !strings.Contains(g, `"result":"0x`+strings.ToLower(t1[2:])) {
			t.Errorf("answer %d: %s", i, g)
		}
	}
}

func TestBatch_aCallThatReverts_getsAnErrorWithItsData_andTheOthersStillAnswer(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	got := concurrently(t, rt, []string{
		readCall(1, "0xaaaaaaaa", t1, "00"),
		readCall(2, "0xaaaaaaaa", t2, "ff"), // the fourth byte of the data after the selector is not 0xff: see echoNode (data[4])
		readCall(3, "0xbbbbbbbb", t1, "00"),
	})
	_ = got
	// echoNode reverts when data[4] == 0xff: the selector is 4 bytes, so byte 4 is the first argument byte.
	got = concurrently(t, rt, []string{
		readCall(11, "0xaaaaaaaa", t1, "00"),
		readCall(12, "0xaaaaaaaa", t2, "ff"),
		readCall(13, "0xbbbbbbbb", t1, "00"),
	})
	if !strings.Contains(got[1], `"error"`) || !strings.Contains(got[1], `"code":3`) || !strings.Contains(got[1], `"data":"0xdead"`) || !strings.Contains(got[1], "execution reverted") {
		t.Errorf("the revert must look like a node's: %s", got[1])
	}
	for _, i := range []int{0, 2} {
		if !strings.Contains(got[i], `"result"`) {
			t.Errorf("call %d must still answer: %s", i, got[i])
		}
	}
}

func TestBatch_aCallThatDependsOnWhoAsksOrIsNotAPlainRead_goesAlone(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	concurrently(t, rt, []string{
		`{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"from":"0x00000000000000000000000000000000000000aa","to":"` + t1 + `","input":"0xaaaaaaaa00"},"latest"]}`,
		`{"jsonrpc":"2.0","id":2,"method":"eth_call","params":[{"to":"` + t1 + `","input":"0xaaaaaaaa00"},"0x10"]}`,
		readCall(3, "0xcccccccc", t1, "00"),
	})
	for _, l := range node.log() {
		if strings.HasPrefix(l, "multicall") {
			t.Errorf("none of these may be batched: %v", node.log())
		}
	}
	if len(node.log()) != 3 {
		t.Errorf("three calls alone: %v", node.log())
	}
}

// The client sends a zero from with every call: that is nobody asking, and the call is still batched.
func TestBatch_aZeroFrom_isStillBatched(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	withFrom := func(id int, to string) string {
		return `{"jsonrpc":"2.0","id":` + itoa(id) + `,"method":"eth_call","params":[{"from":"0x0000000000000000000000000000000000000000","to":"` + to + `","input":"0xaaaaaaaa00","data":"0xaaaaaaaa00"},"latest"]}`
	}
	concurrently(t, rt, []string{withFrom(1, t1), withFrom(2, t2)})
	if log := node.log(); len(log) != 1 || log[0] != "multicall:2" {
		t.Errorf("upstream %v", log)
	}
}

func TestBatch_oneCallAlone_isNotWrapped(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	do(t, rt, readCall(1, "0xaaaaaaaa", t1, "00"))
	if log := node.log(); len(log) != 1 || strings.HasPrefix(log[0], "multicall") {
		t.Errorf("upstream %v", log)
	}
}

// A node without the contract: every call is made alone and gets its answer, and the next reads do not try a batch for a while. A node that only fails
// (a 5xx, a 429) is NOT a broken batch: batching stays on and the node-list rules handle the node.
func TestBatch_aBrokenMulticall_fallsBackToSingleCalls_andSwitchesBatchingOffForAWhile(t *testing.T) {
	node := echoNode()
	node.multicall = false
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching(node, clk)
	bodies := []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01"), readCall(3, "0xbbbbbbbb", t1, "02")}
	got := concurrently(t, rt, bodies)
	for i, g := range got {
		if !strings.Contains(g, `"result"`) || !strings.Contains(g, `"id":`+itoa(i+1)) {
			t.Errorf("call %d must still be answered: %s", i, g)
		}
	}
	multicalls := func() int {
		n := 0
		for _, l := range node.log() {
			if strings.HasPrefix(l, "multicall") {
				n++
			}
		}
		return n
	}
	if multicalls() != 1 {
		t.Errorf("one failed batch, then singles: %v", node.log())
	}
	before := multicalls()
	concurrently(t, rt, []string{readCall(4, "0xaaaaaaaa", t1, "10"), readCall(5, "0xaaaaaaaa", t2, "11")})
	if multicalls() != before {
		t.Errorf("batching is off for a minute after a broken batch: %v", node.log())
	}
	clk.add(5*time.Minute + time.Second)
	before = multicalls()
	concurrently(t, rt, []string{readCall(6, "0xaaaaaaaa", t1, "20"), readCall(7, "0xaaaaaaaa", t2, "21")})
	if multicalls() == before {
		t.Errorf("after the pause a batch is tried again: %v", node.log())
	}
}

func TestBatch_aNodeThatRefusesWith5xx_isNotABrokenBatch_batchingStaysOn(t *testing.T) {
	node := echoNode()
	node.status = 500
	clk := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching(node, clk)
	got := concurrently(t, rt, []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01")})
	for i, g := range got {
		if !strings.Contains(g, `"result"`) {
			t.Errorf("call %d must still be answered alone: %s", i, g)
		}
	}
	node.mu.Lock()
	node.status, node.upstream = 0, nil
	node.mu.Unlock()
	concurrently(t, rt, []string{readCall(3, "0xaaaaaaaa", t1, "10"), readCall(4, "0xaaaaaaaa", t2, "11")})
	found := false
	for _, l := range node.log() {
		found = found || strings.HasPrefix(l, "multicall")
	}
	if !found {
		t.Errorf("a 5xx must not switch batching off: %v", node.log())
	}
}

func TestBatch_a429OnTheBatch_doesNotSwitchBatchingOff(t *testing.T) {
	node := echoNode()
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching(node, c)
	node.mu.Lock()
	node.status = 429
	node.mu.Unlock()
	concurrently(t, rt, []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t1, "01")})
	node.mu.Lock()
	node.status, node.upstream = 0, nil
	node.mu.Unlock()
	c.add(40 * time.Second) // the short backoff is over, the node answers again
	concurrently(t, rt, []string{readCall(3, "0xaaaaaaaa", t1, "02"), readCall(4, "0xaaaaaaaa", t1, "03")})
	for _, l := range node.log() {
		if strings.HasPrefix(l, "multicall") {
			return
		}
	}
	t.Fatalf("after one 429 the next reads went alone: %v", node.log())
}

func batching2(node http.RoundTripper, c *clock) http.RoundTripper {
	a, _ := url.Parse("https://node-a.invalid")
	b, _ := url.Parse("https://node-b.invalid")
	return nodeguard.New(node, nodeguard.Options{
		Nodes: []*url.URL{a, b}, Now: c.now, RecoverAfter: 60 * time.Second, Rand: func() float64 { return 1 },
		Batch: &nodeguard.BatchOptions{Window: 20 * time.Millisecond, Max: 10, OffFor: 5 * time.Minute,
			Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }},
		Sleep: func(ctx context.Context, d time.Duration) error { return nil },
	})
}

func sessions(t *testing.T, rt http.RoundTripper, bodies []string) []string {
	t.Helper()
	out := make([]string, len(bodies))
	var wg sync.WaitGroup
	for i, b := range bodies {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, out[i] = doCtx(t, rt, nodeguard.WithSession(context.Background()), b)
		}()
	}
	wg.Wait()
	return out
}

// A real 429 on a batch follows the rules of a single call: the really asked node rests, and the reads move to the next node, still batched.
func TestBatch_a429OnTheBatch_restsThatNode_andMovesTheReadsToTheNextNode(t *testing.T) {
	node := echoNode()
	node.hostBatch = map[string]int{"node-a.invalid": 429}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching2(node, c)
	got := sessions(t, rt, []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01")})
	for i, g := range got {
		if !strings.Contains(g, `"result"`) {
			t.Errorf("read %d must be answered by the next node: %s", i, g)
		}
	}
	hosts := node.hosts()
	if len(hosts) < 2 || hosts[0] != "node-a.invalid" || hosts[len(hosts)-1] != "node-b.invalid" {
		t.Fatalf("the batch goes to A, A says 429, the reads are batched on B: %v", hosts)
	}
	// A rests: the next reads go to B at once, batched, and A is not asked.
	before := len(node.hosts())
	sessions(t, rt, []string{readCall(3, "0xaaaaaaaa", t1, "02"), readCall(4, "0xaaaaaaaa", t2, "03")})
	for _, h := range node.hosts()[before:] {
		if h != "node-b.invalid" {
			t.Errorf("A rests: %v", node.hosts())
		}
	}
	if len(node.hosts()) == before {
		t.Errorf("the later reads must still be batched: %v", node.log())
	}
	// A minute later the first node is tried first again.
	c.add(61 * time.Second)
	node.mu.Lock()
	node.hostBatch = nil
	node.mu.Unlock()
	before = len(node.hosts())
	sessions(t, rt, []string{readCall(5, "0xaaaaaaaa", t1, "04"), readCall(6, "0xaaaaaaaa", t2, "05")})
	if h := node.hosts(); len(h) <= before || h[before] != "node-a.invalid" {
		t.Errorf("after the rest the first node comes first: %v", h)
	}
}

// A caller that cancels does not fail the batch for the others: not the first caller (whose request the batch is made from), not the one that fills it.
func TestBatch_aCallerThatCancels_doesNotFailTheBatch(t *testing.T) {
	for _, which := range []string{"the first caller", "the caller that fills the batch"} {
		t.Run(which, func(t *testing.T) {
			node := echoNode()
			max := 10 // the first caller cancels before the window ends
			if which != "the first caller" {
				max = 3 // the third call fills the batch and the flush is made at once
			}
			rt := nodeguard.New(node, nodeguard.Options{Now: (&clock{t: time.Unix(1_800_000_000, 0)}).now, Batch: &nodeguard.BatchOptions{Window: 30 * time.Millisecond, Max: max,
				Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }}})
			ctx, cancel := context.WithCancel(context.Background())
			var wg sync.WaitGroup
			results := make([]string, 3)
			start := func(i int, c context.Context) {
				wg.Add(1)
				go func() {
					defer wg.Done()
					_, results[i] = doCtx(t, rt, c, readCall(i+1, "0xaaaaaaaa", t1, "0"+itoa(i)))
				}()
				time.Sleep(3 * time.Millisecond)
			}
			cancelling := 0
			if which != "the first caller" {
				cancelling = 2
			}
			for i := 0; i < 3; i++ {
				if i == cancelling {
					start(i, ctx)
				} else {
					start(i, context.Background())
				}
			}
			cancel()
			wg.Wait()
			for i := 0; i < 3; i++ {
				if i != cancelling && !strings.Contains(results[i], `"result"`) {
					t.Errorf("call %d must still be answered: %s", i+1, results[i])
				}
			}
			batched := false
			for _, l := range node.log() {
				batched = batched || strings.HasPrefix(l, "multicall")
			}
			if !batched {
				t.Errorf("the batch itself must not fail for a caller's cancel (the others went alone): %v", node.log())
			}
		})
	}
}

// A read pinned to a resting node gets our own 429 without any node call: it never switches batching off and never starts a rest.
func TestBatch_aSkippedReadOnARestingNode_neverSwitchesBatchingOff(t *testing.T) {
	node := echoNode()
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching2(node, c)
	pinned := nodeguard.WithSession(context.Background())
	if status, _ := doCtx(t, rt, pinned, readCall(1, "0xaaaaaaaa", t1, "00")); status != 200 { // the read has an answer from A
		t.Fatal(status)
	}
	node.mu.Lock()
	node.hostBatch = map[string]int{"node-a.invalid": 429}
	node.mu.Unlock()
	sessions(t, rt, []string{readCall(2, "0xaaaaaaaa", t1, "01"), readCall(3, "0xaaaaaaaa", t2, "02")}) // other reads: A says 429 once and rests
	node.mu.Lock()
	node.hostBatch = nil
	node.upstream, node.batchHost = nil, nil
	node.mu.Unlock()
	// The pinned read keeps coming while A rests: skipped, no node call.
	for i := 0; i < 3; i++ {
		c.add(10 * time.Second)
		doCtx(t, rt, pinned, readCall(10+i, "0xaaaaaaaa", t1, "1"+itoa(i)))
	}
	// A rests a minute; a new read after that is batched again.
	c.add(40 * time.Second)
	sessions(t, rt, []string{readCall(20, "0xaaaaaaaa", t1, "20"), readCall(21, "0xaaaaaaaa", t2, "21")})
	found := false
	for _, l := range node.log() {
		found = found || strings.HasPrefix(l, "multicall")
	}
	if !found {
		t.Errorf("batching must still be on after skipped reads: %v", node.log())
	}
}

func (n *batchNode) hosts() []string {
	n.mu.Lock()
	defer n.mu.Unlock()
	return append([]string(nil), n.batchHost...)
}

// A 429 on a batch rests the node for the 429 window only (10 s by default): 15 s later the first node is tried first again, not 60 s later.
func TestBatch_a429OnTheBatch_restsForTheWindowOnly_notTheMinute(t *testing.T) {
	node := echoNode()
	node.hostBatch = map[string]int{"node-a.invalid": 429}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching2(node, c)
	sessions(t, rt, []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01")})
	c.add(15 * time.Second)
	node.mu.Lock()
	node.hostBatch = nil
	node.mu.Unlock()
	before := len(node.hosts())
	sessions(t, rt, []string{readCall(3, "0xaaaaaaaa", t1, "02"), readCall(4, "0xaaaaaaaa", t2, "03")})
	if h := node.hosts(); len(h) <= before || h[before] != "node-a.invalid" {
		t.Fatalf("15 s after a 429 the batch goes to the first node again: %v", h)
	}
}

// A JSON-RPC limit answer (HTTP 200, error -32005) on a batch is a limit like a 429: the node rests for the 429 window (10 s), not the minute of an error.
func TestBatch_aJSONRPCLimitOnTheBatch_restsForTheWindowOnly_notTheMinute(t *testing.T) {
	node := echoNode()
	node.hostLimit = map[string]bool{"node-a.invalid": true}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	rt := batching2(node, c)
	got := sessions(t, rt, []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01")})
	for i, g := range got {
		if !strings.Contains(g, `"result"`) {
			t.Errorf("read %d must be answered by the next node: %s", i, g)
		}
	}
	c.add(15 * time.Second)
	node.mu.Lock()
	node.hostLimit = nil
	node.mu.Unlock()
	before := len(node.hosts())
	sessions(t, rt, []string{readCall(3, "0xaaaaaaaa", t1, "02"), readCall(4, "0xaaaaaaaa", t2, "03")})
	if h := node.hosts(); len(h) <= before || h[before] != "node-a.invalid" {
		t.Fatalf("15 s after a JSON-RPC limit the batch goes to the first node again: %v", h)
	}
}

// A node 1 that accepts the batch and never answers: the batch has its own try limit, node 1 rests, and the reads are answered, batched, by node 2 in time.
func TestBatch_aHungNode1_theReadsAreAnsweredByNode2_inTime(t *testing.T) {
	node := echoNode()
	node.hangHost = map[string]bool{"node-a.invalid": true}
	c := &clock{t: time.Unix(1_800_000_000, 0)}
	a, _ := url.Parse("https://node-a.invalid")
	b, _ := url.Parse("https://node-b.invalid")
	rt := nodeguard.New(node, nodeguard.Options{Nodes: []*url.URL{a, b}, Now: c.now, RecoverAfter: 60 * time.Second, TryTimeout: 300 * time.Millisecond,
		Batch: &nodeguard.BatchOptions{Window: 20 * time.Millisecond, Max: 10, OffFor: 5 * time.Minute,
			Batchable: func(_, input string) bool { return strings.HasPrefix(input, "0xaaaaaaaa") }}})
	ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
	defer cancel()
	begun := time.Now()
	out := make([]string, 3)
	var wg sync.WaitGroup
	for i := range out {
		wg.Add(1)
		go func() {
			defer wg.Done()
			_, out[i] = doCtx(t, rt, nodeguard.WithSession(ctx), readCall(10+i, "0xaaaaaaaa", t1, "0"+itoa(i)))
		}()
	}
	wg.Wait()
	if d := time.Since(begun); d > 3*time.Second {
		t.Fatalf("the page took %s: node 2 must answer within the page deadline", d)
	}
	for i, g := range out {
		if !strings.Contains(g, `"result"`) {
			t.Errorf("read %d: %s", i, g)
		}
	}
	if h := node.hosts(); len(h) == 0 || h[len(h)-1] != "node-b.invalid" {
		t.Fatalf("hosts %v: the batch must end on node B", h)
	}
}

func readCallAt(id int, sel, to, arg, block string) string {
	return `{"jsonrpc":"2.0","id":` + itoa(id) + `,"method":"eth_call","params":[{"to":"` + to + `","input":"` + sel + arg + `"},"` + block + `"]}`
}

// A read pinned to one block (every call of one guard read asks at the same block number) is batched like a read at "latest": the calls at the same
// block go as one aggregate3 AT that block, and calls at another block, or at "latest", never share its batch.
func TestBatch_readsAtOneBlockNumber_goAsOneMulticallAtThatBlock(t *testing.T) {
	node := echoNode()
	rt := batching(node, &clock{t: time.Unix(1_800_000_000, 0)})
	got := concurrently(t, rt, []string{
		readCallAt(1, "0xaaaaaaaa", t1, "01", "0x64"),
		readCallAt(2, "0xbbbbbbbb", t2, "02", "0x64"),
		readCallAt(3, "0xaaaaaaaa", t1, "03", "0x64"),
		readCallAt(4, "0xaaaaaaaa", t1, "04", "0x65"),
		readCallAt(5, "0xaaaaaaaa", t1, "05", "0x65"),
		readCall(6, "0xaaaaaaaa", t1, "06"),
		readCall(7, "0xaaaaaaaa", t1, "07"),
	})
	for i, g := range got {
		if !strings.Contains(g, `"id":`+itoa(i+1)) || !strings.Contains(g, `"result":"0x`) {
			t.Errorf("answer %d: %s", i+1, g)
		}
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	at := map[string]string{}
	for i, tag := range node.batchAt {
		at[tag] = node.upstream[i]
	}
	if len(node.upstream) != 3 || at["0x64"] != "multicall:3" || at["0x65"] != "multicall:2" || at["latest"] != "multicall:2" {
		t.Errorf("upstream %v at %v: want one multicall per block tag", node.upstream, node.batchAt)
	}
}

// A node one block behind (a load-balanced provider) answers a batch at the new block number with a JSON-RPC error such as -32000 "header not found".
// That is the node's fault, not the batch's: the reads move to the next node, still batched, and batching stays on for the next read.
func TestBatch_aNodeBehindThePinnedBlock_movesTheBatchToTheNextNode_andBatchingStaysOn(t *testing.T) {
	node := echoNode()
	node.hostBehind = map[string]bool{"node-a.invalid": true}
	rt := batching2(node, &clock{t: time.Unix(1_800_000_000, 0)})
	got := sessions(t, rt, []string{readCallAt(1, "0xaaaaaaaa", t1, "00", "0x64"), readCallAt(2, "0xaaaaaaaa", t2, "01", "0x64")})
	for i, g := range got {
		if !strings.Contains(g, `"result":"0x`) {
			t.Errorf("read %d must be answered by the next node: %s", i+1, g)
		}
	}
	if h := node.hosts(); len(h) != 2 || h[0] != "node-a.invalid" || h[1] != "node-b.invalid" {
		t.Fatalf("the batch goes to A, A is behind, the same batch goes to B: %v", h)
	}
	node.mu.Lock()
	node.hostBehind = nil
	node.mu.Unlock()
	before := len(node.log())
	sessions(t, rt, []string{readCallAt(3, "0xaaaaaaaa", t1, "02", "0x65"), readCallAt(4, "0xaaaaaaaa", t2, "03", "0x65")})
	if l := node.log()[before:]; len(l) != 1 || l[0] != "multicall:2" {
		t.Errorf("batching must stay on after a node behind the block: %v", l)
	}
}
