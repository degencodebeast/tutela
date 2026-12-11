// Package loadcheck is a local stand-in for a JSON-RPC node, for the deploy load check (scripts/load-check.sh): it answers the reads the server makes for one
// scripted loan, counts what it is asked by method, and answers HTTP 429 when it is asked more often than its limit. No network, no real node.
package loadcheck

import (
	"encoding/hex"
	"encoding/json"
	"io"
	"math/big"
	"math/rand"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
)

// Multicall3 is the batching contract the node knows.
const Multicall3 = "0xcA11bde05977b3631167028862bE2a173976CA11"

var multicallABI = func() abi.ABI {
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

// Node is the stub. Requests are counted per second (by the wall clock) and an HTTP request above Limit in one second gets a 429.
type Node struct {
	Name  string
	Limit int // HTTP requests a second before a 429 (0: no limit)
	// LatencyMin and LatencyMax make each answer take a time between them (a real node is never instant).
	LatencyMin, LatencyMax time.Duration
	names                  map[string]string
	head                   []byte

	// Force429 makes every request answer 429 while it is true (a burst).
	Force429 atomic.Bool

	mu        sync.Mutex
	requests  int            // HTTP requests received
	subCalls  int            // JSON-RPC calls, a batched call counting each of its calls
	throttled int            // answers of 429
	marked    int            // answers of 429 since Mark (not counting a forced burst)
	byMethod  map[string]int // by method; an eth_call by the name of the function it calls
	perSecond map[int64]int  // HTTP requests by wall-clock second
	window    int64
	inWindow  int
}

// NewNode makes a stub node that answers the reads of one scripted loan (10 NVDAc supplied, 1000 USDC of debt, an active rule at 1.15 to 1.25).
func NewNode(name string, limit int, names map[string]string) *Node {
	head, _ := json.Marshal(&types.Header{Number: big.NewInt(100), Difficulty: new(big.Int), Time: uint64(time.Now().Unix())})
	return &Node{Name: name, Limit: limit, names: names, head: head, byMethod: map[string]int{}, perSecond: map[int64]int{}}
}

// Stats is what the node counted.
type Stats struct {
	Requests, SubCalls, Throttled int
	ByMethod                      map[string]int
	PerSecond                     map[int64]int
}

// Stats returns a copy of the counters.
func (n *Node) Stats() Stats {
	n.mu.Lock()
	defer n.mu.Unlock()
	s := Stats{Requests: n.requests, SubCalls: n.subCalls, Throttled: n.throttled, ByMethod: map[string]int{}, PerSecond: map[int64]int{}}
	for k, v := range n.byMethod {
		s.ByMethod[k] = v
	}
	for k, v := range n.perSecond {
		s.PerSecond[k] = v
	}
	return s
}

// OverLimit is the number of 429 answered because the node was asked above its limit (not the forced burst), since the last Reset.
func (n *Node) OverLimit() int {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.marked
}

// Reset clears the counters.
func (n *Node) Reset() {
	n.mu.Lock()
	defer n.mu.Unlock()
	n.requests, n.subCalls, n.throttled, n.marked, n.inWindow = 0, 0, 0, 0, 0
	n.byMethod, n.perSecond = map[string]int{}, map[int64]int{}
}

func (n *Node) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	raw, _ := io.ReadAll(r.Body)
	now := time.Now().Unix()
	n.mu.Lock()
	n.requests++
	n.perSecond[now]++
	if now != n.window {
		n.window, n.inWindow = now, 0
	}
	n.inWindow++
	limited := n.Force429.Load() || (n.Limit > 0 && n.inWindow > n.Limit)
	if limited {
		n.throttled++
		if !n.Force429.Load() {
			n.marked++
		}
		n.mu.Unlock()
		http.Error(w, "Too Many Requests", http.StatusTooManyRequests)
		return
	}
	n.mu.Unlock()
	if n.LatencyMax > 0 {
		time.Sleep(n.LatencyMin + time.Duration(rand.Int63n(int64(n.LatencyMax-n.LatencyMin)+1)))
	}
	var req struct {
		ID     json.RawMessage   `json:"id"`
		Method string            `json:"method"`
		Params []json.RawMessage `json:"params"`
	}
	if json.Unmarshal(raw, &req) != nil {
		http.Error(w, "bad request", http.StatusBadRequest)
		return
	}
	result, revert := n.serve(req.Method, req.Params)
	w.Header().Set("Content-Type", "application/json")
	if revert != nil {
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":3,"message":"execution reverted","data":"0x` + hex.EncodeToString(revert) + `"}}`))
		return
	}
	_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + string(result) + `}`))
}

func (n *Node) count(method string, subs int) {
	n.mu.Lock()
	n.byMethod[method]++
	n.subCalls += subs
	n.mu.Unlock()
}

// serve answers one JSON-RPC call: a JSON result, or revert data.
func (n *Node) serve(method string, params []json.RawMessage) (json.RawMessage, []byte) {
	if method != "eth_call" {
		n.count(method, 1)
		switch method {
		case "eth_blockNumber":
			return json.RawMessage(`"0x64"`), nil
		case "eth_getLogs":
			return json.RawMessage(`[]`), nil
		}
		return n.head, nil
	}
	var c struct{ To, Data, Input string }
	_ = json.Unmarshal(params[0], &c)
	data := common.FromHex(c.Input + c.Data)
	if strings.EqualFold(c.To, Multicall3) {
		args, err := multicallABI.Methods["aggregate3"].Inputs.Unpack(data[4:])
		if err != nil {
			return nil, []byte{}
		}
		subs := *abi.ConvertType(args[0], new([]subCall)).(*[]subCall)
		n.count("eth_call:aggregate3", len(subs))
		results := make([]subResult, len(subs))
		for i, sc := range subs {
			name := n.names[hexSel(sc.CallData)]
			n.count("  batched:"+name, 0)
			words, revert := Answer(name, sc.CallData[4:])
			if revert != nil {
				results[i] = subResult{Success: false, ReturnData: revert}
				continue
			}
			results[i] = subResult{Success: true, ReturnData: pack(words)}
		}
		out, _ := multicallABI.Methods["aggregate3"].Outputs.Pack(results)
		b, _ := json.Marshal("0x" + hex.EncodeToString(out))
		return b, nil
	}
	name := n.names[hexSel(data)]
	n.count("eth_call:"+name, 1)
	words, revert := Answer(name, data[4:])
	if revert != nil {
		return nil, revert
	}
	b, _ := json.Marshal("0x" + hex.EncodeToString(pack(words)))
	return b, nil
}

func hexSel(data []byte) string {
	if len(data) < 4 {
		return ""
	}
	return "0x" + hex.EncodeToString(data[:4])
}

func pack(words []*big.Int) []byte {
	var out []byte
	for _, v := range words {
		out = append(out, common.LeftPadBytes(v.Bytes(), 32)...)
	}
	return out
}

// Answer is the scripted loan: the reads of the guard read, the checks and the estimate, one word per value. A revert comes back as its data (a nil first
// result and a non-nil second).
func Answer(method string, args []byte) ([]*big.Int, []byte) {
	w := func(v ...int64) []*big.Int {
		out := make([]*big.Int, len(v))
		for i, x := range v {
			out[i] = big.NewInt(x)
		}
		return out
	}
	e16 := big.NewInt(1e16)
	id := int64(-1)
	if len(args) >= 32 {
		id = new(big.Int).SetBytes(args[:32]).Int64()
	}
	const usdc = 7
	switch method {
	case "getUserAccountData":
		out := w(0, 0, 0, 0, 0, 1, 1)
		out[2] = new(big.Int).Mul(big.NewInt(130), e16)
		return out, nil
	case "ruleOf":
		return []*big.Int{new(big.Int).Mul(big.NewInt(115), e16), new(big.Int).Mul(big.NewInt(125), e16), big.NewInt(5), big.NewInt(1)}, nil
	case "MIN_REPAY":
		return w(5_000_000), nil
	case "sliceCap":
		return w(5_000_000), nil
	case "getUserSuppliedAssets":
		if id == 5 {
			return w(1_000_000_000), nil
		}
		return w(0), nil
	case "withdrawAllowance":
		return w(1_000_000_000), nil
	case "getUserTotalDebt":
		return w(1_000_000_000), nil
	case "getReserve":
		if id == usdc {
			return w(7, 0, 0, 6, 0, 0, 0), nil
		}
		return w(5, 0, 0, 8, 0, 0, 0), nil
	case "getReservePrice":
		if id == usdc {
			return w(100_000_000), nil
		}
		return w(20_000_000_000), nil
	case "getReserveCount":
		return w(9), nil
	case "getUserReserveStatus":
		return w(0, 0), nil
	case "getReserveConfig":
		return w(0, 0, 0, 0, 0), nil
	case "getDynamicReserveConfig":
		return w(7000, 10500, 100), nil
	case "getUserPosition":
		return w(0, 0, 0, 1, 0), nil
	case "latestRoundData":
		return w(1, 1, 1_800_000_000, 1_800_000_000, 1), nil
	case "previewProtect":
		return nil, []byte{}
	default: // addresses, approvals and the limits that no check here reads
		return w(1), nil
	}
}
