package loan_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// callRecorder is a node that answers an eth_call with an empty result and keeps the call data of each.
type callRecorder struct {
	mu    sync.Mutex
	calls []string
}

func (c *callRecorder) client(t *testing.T) *rpc.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Method == "eth_call" {
			var msg struct {
				Data  string `json:"data"`
				Input string `json:"input"`
			}
			_ = json.Unmarshal(req.Params[0], &msg)
			c.mu.Lock()
			c.calls = append(c.calls, msg.Data+msg.Input)
			c.mu.Unlock()
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":"0x"}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

// The guard's protect takes (borrower, zeroTip, maxRepay). The keeper's simulation and the page's check must send
// the three-argument form to the guard named in the shared config; the old two-argument form has another selector and
// the guard would revert it.
func TestSimulateProtect_sendsTheThreeArgumentForm_toTheConfiguredGuard(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	var rec callRecorder
	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	reason, err := loan.SimulateProtect(context.Background(), ethclient.NewClient(rec.client(t)), cfg, common.Address{}, borrower)
	if err != nil || reason != "" {
		t.Fatalf("reason %q err %v", reason, err)
	}
	if len(rec.calls) != 1 {
		t.Fatalf("%d eth_calls, want 1", len(rec.calls))
	}
	want := crypto.Keccak256([]byte("protect(address,bool,uint256)"))[:4]
	old := crypto.Keccak256([]byte("protect(address,bool)"))[:4]
	data := common.FromHex(rec.calls[0])
	if len(data) != 4+3*32 || common.Bytes2Hex(data[:4]) != common.Bytes2Hex(want) || common.Bytes2Hex(data[:4]) == common.Bytes2Hex(old) {
		t.Fatalf("call data %x: want selector %x and 3 words", data, want)
	}
	if common.BytesToAddress(data[4:36]) != borrower || new(big.Int).SetBytes(data[36:68]).Sign() != 0 {
		t.Errorf("borrower or zero-tip word wrong: %x", data)
	}
	if got := new(big.Int).SetBytes(data[68:100]); got.Cmp(loan.LargestRepay) != 0 {
		t.Errorf("maxRepay %s, want the largest amount (the guard's own size)", got)
	}
}
