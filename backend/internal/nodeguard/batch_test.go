package nodeguard_test

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"io"
	"net/http"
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
	mu        sync.Mutex
	upstream  []string // each request's "to" and, for a batch, the number of calls
	multicall bool     // the contract exists
	status    int      // when not 0, every batch answers with this HTTP status
	answer    func(to common.Address, data []byte) (ret []byte, ok bool)
}

func (n *batchNode) RoundTrip(req *http.Request) (*http.Response, error) {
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
	defer n.mu.Unlock()
	if strings.EqualFold(c.To, nodeguard.Multicall3) {
		data := common.FromHex(input)
		args, err := testMulticallABI.Methods["aggregate3"].Inputs.Unpack(data[4:])
		if err != nil {
			return reply(200, `{"jsonrpc":"2.0","id":`+string(r.ID)+`,"error":{"code":-32000,"message":"bad calldata"}}`)
		}
		calls := *abi.ConvertType(args[0], new([]subCall)).(*[]subCall)
		n.upstream = append(n.upstream, "multicall:"+itoa(len(calls)))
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

// A node without the contract (or that refuses the batch): every call is made alone and gets its answer, and the next reads do not try a batch for a while.
func TestBatch_aBatchThatFails_fallsBackToSingleCalls_andSwitchesBatchingOffForAWhile(t *testing.T) {
	for _, c := range []struct {
		name string
		node *batchNode
	}{
		{"no contract", func() *batchNode { n := echoNode(); n.multicall = false; return n }()},
		{"node refuses", func() *batchNode { n := echoNode(); n.status = 500; return n }()},
	} {
		t.Run(c.name, func(t *testing.T) {
			clk := &clock{t: time.Unix(1_800_000_000, 0)}
			rt := batching(c.node, clk)
			bodies := []string{readCall(1, "0xaaaaaaaa", t1, "00"), readCall(2, "0xaaaaaaaa", t2, "01"), readCall(3, "0xbbbbbbbb", t1, "02")}
			got := concurrently(t, rt, bodies)
			for i, g := range got {
				if !strings.Contains(g, `"result"`) || !strings.Contains(g, `"id":`+itoa(i+1)) {
					t.Errorf("call %d must still be answered: %s", i, g)
				}
			}
			multicalls := 0
			for _, l := range c.node.log() {
				if strings.HasPrefix(l, "multicall") {
					multicalls++
				}
			}
			if multicalls < 1 || multicalls > 2 { // a 5xx gets the one quick retry of any read
				t.Errorf("one failed batch (with its one quick retry), then singles: %v", c.node.log())
			}
			before := len(c.node.log())
			concurrently(t, rt, []string{readCall(4, "0xaaaaaaaa", t1, "10"), readCall(5, "0xaaaaaaaa", t2, "11")})
			for _, l := range c.node.log()[before:] {
				if strings.HasPrefix(l, "multicall") {
					t.Errorf("batching is off for a minute after a failed batch: %v", c.node.log())
				}
			}
			clk.add(61 * time.Second)
			before = len(c.node.log())
			concurrently(t, rt, []string{readCall(6, "0xaaaaaaaa", t1, "20"), readCall(7, "0xaaaaaaaa", t2, "21")})
			if l := c.node.log()[before:]; len(l) == 0 || !strings.HasPrefix(l[0], "multicall") {
				t.Errorf("after the minute a batch is tried again: %v", l)
			}
		})
	}
}
