package loan

import (
	"context"
	"encoding/hex"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
)

// count runs one read against the scripted node and returns how many requests reached it.
func (n *guardNode) count(t *testing.T, run func(*Reader) error) int {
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
	n.calls = map[string]int{}
	n.totalCalls = 0
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		n.totalCalls++
		part := `"result":` + string(head)
		if req.Method == "eth_call" {
			var call struct{ Data, Input string }
			_ = json.Unmarshal(req.Params[0], &call)
			data := common.FromHex(call.Input + call.Data)
			name := names[string(data[:4])]
			n.calls[name]++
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
	if err := run(NewReader(client, cfg)); err != nil {
		t.Fatal(err)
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
		"estimate (one slider position)":        34,
		"weekend read (node part)":              24,
		"health page (one address)":             15,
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
