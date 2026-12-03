package loan_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// L3: the three reads of a window wait use one block number. The scripted node moves its head with every eth_blockNumber
// answer (100, 101, ...) and records the block of each eth_call: all three must name block 100, and the head is read once.
func TestReadWait_windowReadsUseOneBlock_whileTheHeadMoves(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	word := func(v int64) string { return common.Bytes2Hex(common.LeftPadBytes(big.NewInt(v).Bytes(), 32)) }
	answers := map[string]string{
		string(cfg.GuardABI.Methods["budgetOf"].ID):      word(1000) + word(2000) + word(0),
		string(cfg.GuardABI.Methods["BUDGET_WINDOW"].ID): word(120),
		string(cfg.GuardABI.Methods["budgetLeft"].ID):    word(4_250_000),
	}
	head := int64(100)
	headReads := 0
	var blocks []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
			Params []json.RawMessage
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `"0x"`
		switch req.Method {
		case "eth_blockNumber":
			headReads++
			result = `"0x` + big.NewInt(head).Text(16) + `"`
			head++
		case "eth_call":
			var call struct{ Data, Input string }
			_ = json.Unmarshal(req.Params[0], &call)
			data := strings.TrimPrefix(call.Input+call.Data, "0x")
			selector := string(common.Hex2Bytes(data[:8]))
			var block string
			_ = json.Unmarshal(req.Params[1], &block)
			blocks = append(blocks, block)
			result = `"0x` + answers[selector] + `"`
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	wait, err := loan.NewReader(client, cfg).ReadWait(context.Background(), common.HexToAddress("0xb0b"), "WindowBudgetUsed(1, 2, 3)")
	if err != nil {
		t.Fatal(err)
	}
	if wait == nil || wait.EndsAt != 1120 || wait.BudgetLeft.Int64() != 4_250_000 {
		t.Fatalf("wait %+v, want the window ending at 1120 with 4,250,000 left", wait)
	}
	if headReads != 1 || len(blocks) != 3 {
		t.Fatalf("head read %d times, %d calls, want 1 and 3", headReads, len(blocks))
	}
	for i, b := range blocks {
		if b != "0x64" {
			t.Errorf("call %d at block %s, want the one head read, 0x64", i, b)
		}
	}
}

// A malformed cooldown refusal is an error from ReadWait, so the guard read fails and the page shows a read failure.
func TestReadWait_malformedCooldown_isAnError(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	client, err := rpc.Dial("http://127.0.0.1:1")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	if wait, err := loan.NewReader(client, cfg).ReadWait(context.Background(), common.Address{}, "InCooldown(endsAt=12x)"); err == nil || wait != nil {
		t.Errorf("wait %v err %v, want an error", wait, err)
	}
}
