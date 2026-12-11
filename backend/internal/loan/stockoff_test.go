package loan

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
)

// guardNode is a scripted node with one loan: 10 NVDAc supplied, 1000 USDC of debt, an active rule at 1.15 to 1.25.
type guardNode struct {
	sliceCap   int64
	ruleOff    bool
	healthE2   int64  // the health factor in hundredths
	otherStock int64  // supplied units of a second stock (reserve 1), and a second active collateral
	flagged    bool   // the supplied stocks are flagged as collateral for the spoke (the loan then has collateral entries)
	refusal    []byte // revert data of previewProtect
	noLoan     bool   // the address has no debt
	// refuse, when set, makes the node refuse a read (by method and its first argument as a number, -1 when it has none), alone or inside a batch.
	refuse func(method string, id int64) bool
	// multicallDown makes the node answer every Multicall3 call with an error.
	multicallDown bool
	calls         map[string]int
	totalCalls    int
	// blocks counts the eth_calls by the block they ask at ("latest" or a number).
	blocks map[string]int
}

func (n *guardNode) answer(method string, args []byte) (words []*big.Int, refused bool) {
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
	if n.refuse != nil && n.refuse(method, id) {
		return nil, true
	}
	switch method {
	case "getUserAccountData":
		out := w(0, 0, 0, 0, 0, 1, 1)
		if n.noLoan {
			out[6] = big.NewInt(0)
		}
		if n.otherStock > 0 {
			out[5] = big.NewInt(2)
		}
		out[2] = new(big.Int).Mul(big.NewInt(n.healthE2), e16)
		return out, false
	case "ruleOf":
		if n.ruleOff {
			return w(0, 0, 0, 0), false
		}
		return []*big.Int{new(big.Int).Mul(big.NewInt(115), e16), new(big.Int).Mul(big.NewInt(125), e16), big.NewInt(5), big.NewInt(1)}, false
	case "MIN_REPAY":
		return w(5_000_000), false
	case "sliceCap":
		return w(n.sliceCap), false
	case "getUserSuppliedAssets":
		if id == 5 {
			return w(1_000_000_000), false
		}
		if id == 1 {
			return w(n.otherStock), false
		}
		return w(0), false
	case "withdrawAllowance":
		return w(1_000_000_000), false
	case "getUserTotalDebt":
		return w(1_000_000_000), false
	case "getReserve":
		if id == usdcReserve {
			return w(7, 0, 0, 6, 0, 0, 0), false
		}
		return w(5, 0, 0, 8, 0, 0, 0), false
	case "getReservePrice":
		if id == usdcReserve {
			return w(100_000_000), false
		}
		return w(20_000_000_000), false
	case "getReserveCount":
		return w(9), false
	case "getUserReserveStatus":
		if n.flagged && (id == 5 || (id == 1 && n.otherStock > 0)) {
			return w(1, 0), false
		}
		return w(0, 0), false
	case "getReserveConfig":
		return w(0, 0, 0, 0, 0), false
	case "getUserPosition":
		return w(0, 0, 0, 1, 0), false
	case "getDynamicReserveConfig":
		return w(7000, 10500, 100), false
	case "latestRoundData":
		return w(1, 1, 1_800_000_000, 1_800_000_000, 1), false
	case "previewProtect":
		return nil, true
	case "getBlockNumber":
		return w(100), false
	default: // addresses, approvals and the limits that no check here reads
		return w(1), false
	}
}

func (n *guardNode) read(t *testing.T) GuardView { return n.readWith(t, (*Reader).ReadPageGuard) }

func (n *guardNode) readWith(t *testing.T, read func(*Reader, context.Context, common.Address) (GuardView, error)) GuardView {
	t.Helper()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	cfg.Guard = common.HexToAddress("0xa1")
	names := map[string]string{}
	for _, a := range []abi.ABI{cfg.GuardABI, SpokeABI, positionsABI, guardReadABI} {
		for _, m := range a.Methods {
			names[string(m.ID)] = m.RawName
		}
	}
	head, _ := json.Marshal(&types.Header{Number: big.NewInt(100), Difficulty: new(big.Int), Time: 1_800_000_000})
	n.calls, n.blocks = map[string]int{}, map[string]int{}
	var mu sync.Mutex // the reads of one guard read run together
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		mu.Lock()
		defer mu.Unlock()
		n.totalCalls++
		part := `"result":` + string(head)
		if req.Method == "eth_call" {
			var call struct{ Data, Input string }
			_ = json.Unmarshal(req.Params[0], &call)
			data := common.FromHex(call.Input + call.Data)
			name := names[string(data[:4])]
			if name == "" {
				t.Errorf("a call the test does not know: %x", data[:4])
			}
			n.calls[name]++
			var block string
			_ = json.Unmarshal(req.Params[1], &block)
			n.blocks[block]++
			words, refused := n.answer(name, data[4:])
			part = `"error":{"code":3,"message":"execution reverted","data":"0x` + hex.EncodeToString(n.refusal) + `"}`
			if !refused {
				var b strings.Builder
				for _, v := range words {
					b.WriteString(hex.EncodeToString(common.LeftPadBytes(v.Bytes(), 32)))
				}
				part = `"result":"0x` + b.String() + `"`
			}
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,` + part + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	v, err := read(NewReader(client, cfg), context.Background(), common.HexToAddress("0xb0b"))
	if err != nil {
		t.Fatal(err)
	}
	return v
}

func revertData(signature string, args ...int64) []byte {
	data := crypto.Keccak256([]byte(signature))[:4]
	for _, a := range args {
		data = append(data, common.LeftPadBytes(big.NewInt(a).Bytes(), 32)...)
	}
	return data
}

// The owner turned the guarded stock off (cap 0: the guard never acts on it again, a cap only goes down), or capped it under
// the smallest repay (5 USDC: the guard acts only when a repay within the cap reaches the target or pays the whole debt).
// The page must know at any health factor, not only under the trigger.
func TestReadPageGuard_aStockTurnedOffOrCappedUnderTheMinimum_atAnyHealthFactor(t *testing.T) {
	cooldown := revertData("InCooldown(uint256)", 1_800_000_500)
	for _, c := range []struct {
		name       string
		cap, hfE2  int64
		refusal    []byte
		wantCause  string
		wantStatus StatusKind
	}{
		{"healthy, turned off", 0, 130, nil, "stockOff", StatusOn},
		{"healthy, capped one unit under the minimum", 4_999_999, 130, nil, "stockCapped", StatusOn},
		{"healthy, capped at one unit", 1, 130, nil, "stockCapped", StatusOn},
		{"healthy, capped at the minimum", 5_000_000, 130, nil, "", StatusOn},
		{"resting after a protect, turned off", 0, 110, cooldown, "stockOff", StatusWaiting},
		{"resting after a protect, the stock is on", 5_000_000, 110, cooldown, "", StatusWaiting},
		{"under the trigger, turned off", 0, 110, revertData("StockOff(uint256)", 5), "stockOff", StatusStuck},
	} {
		t.Run(c.name, func(t *testing.T) {
			v := (&guardNode{sliceCap: c.cap, healthE2: c.hfE2, refusal: c.refusal}).read(t)
			if v.CannotAct != c.wantCause || v.Status.Kind != c.wantStatus {
				t.Errorf("cannotAct %q status %s, want %q and %s", v.CannotAct, v.Status.Kind, c.wantCause, c.wantStatus)
			}
		})
	}
}

// With no rule there is no guarded stock to ask about.
func TestReadPageGuard_noRule_readsNoSliceCap(t *testing.T) {
	n := &guardNode{ruleOff: true, healthE2: 130}
	if v := n.read(t); v.CannotAct != "" || n.calls["sliceCap"] != 0 {
		t.Errorf("cannotAct %q, %d slice cap reads", v.CannotAct, n.calls["sliceCap"])
	}
}

// One guard read asks every call at one block: the head it read first (block 100 here). A read whose calls spanned a new block could mix a
// position from before a protect with a guard limit from after it, and the page would show a verdict that was never true at any block.
func TestReadPageGuard_asksEveryCallAtOneBlock_theHead(t *testing.T) {
	for _, c := range []struct {
		name string
		node *guardNode
		read func(*Reader, context.Context, common.Address) (GuardView, error)
	}{
		{"page, above the trigger", &guardNode{sliceCap: 5_000_000, healthE2: 130}, (*Reader).ReadPageGuard},
		{"page, under the trigger, waiting", &guardNode{sliceCap: 5_000_000, healthE2: 110, refusal: revertData("WindowBudgetUsed(uint256)", 1_800_000_500)}, (*Reader).ReadPageGuard},
		{"keeper, under the trigger", &guardNode{healthE2: 110, refusal: revertData("InCooldown(uint256)", 1_800_000_500)}, (*Reader).ReadGuard},
		{"no rule", &guardNode{ruleOff: true, healthE2: 130}, (*Reader).ReadPageGuard},
	} {
		t.Run(c.name, func(t *testing.T) {
			v := c.node.readWith(t, c.read)
			if len(c.node.blocks) != 1 || c.node.blocks["0x64"] == 0 {
				t.Errorf("eth_calls by block %v: want every call at 0x64", c.node.blocks)
			}
			if v.Block != 100 {
				t.Errorf("block %d, want 100", v.Block)
			}
		})
	}
}

// What one guard read costs at the node. An open page reads once a minute, so a change here changes the node's load.
func TestReadPageGuard_costInNodeCalls(t *testing.T) {
	healthy, low := &guardNode{sliceCap: 5_000_000, healthE2: 130}, &guardNode{sliceCap: 5_000_000, healthE2: 110, refusal: revertData("InCooldown(uint256)", 1_800_000_500)}
	healthy.read(t)
	low.read(t)
	t.Logf("node calls per read: %d, and %d under the trigger", healthy.totalCalls, low.totalCalls)
	if healthy.totalCalls > 60 || low.totalCalls > 61 {
		t.Errorf("node calls per read: %d, and %d under the trigger", healthy.totalCalls, low.totalCalls)
	}
}

// The keeper reads with ReadGuard: its node calls are the same as before the page needed the slice cap.
func TestReadGuard_theKeepersRead_makesNoPageCall(t *testing.T) {
	for _, c := range []struct {
		name  string
		node  *guardNode
		calls int
	}{
		{"above the trigger", &guardNode{healthE2: 130}, 53},
		{"under the trigger, waiting", &guardNode{healthE2: 110, refusal: revertData("InCooldown(uint256)", 1_800_000_500)}, 54},
		// The head read that pins the read to one block; with a rule, the market check already read the head.
		{"no rule", &guardNode{ruleOff: true, healthE2: 130}, 26},
	} {
		t.Run(c.name, func(t *testing.T) {
			v := c.node.readWith(t, (*Reader).ReadGuard)
			if c.node.calls["sliceCap"] != 0 || c.node.totalCalls != c.calls || v.CannotAct != "" {
				t.Errorf("%d slice cap reads, %d calls (want %d), cannotAct %q", c.node.calls["sliceCap"], c.node.totalCalls, c.calls, v.CannotAct)
			}
		})
	}
}
