package fork_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// ArmGuard puts a rule on the fork guard without a signature: the rule words go into the guard's storage, and the
// borrower (impersonated) approves the two position managers and the withdraw allowance by direct calls. This test
// reads the writes from a recording node; the next test proves the storage layout against the real guard.
func TestArmGuard_writesTheRuleWordsAndSendsTheThreeApprovals(t *testing.T) {
	nodeInfo := true
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	giver := common.HexToAddress("0x00000000000000000000000000000000000610e4")
	taker := common.HexToAddress("0x000000000000000000000000000000000007a4e4")
	var mu sync.Mutex
	var storage []string // "slot=word", in order
	type sent struct{ to, data string }
	var sends []sent
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `null`
		mu.Lock()
		switch req.Method {
		case "web3_clientVersion":
			result = `"anvil/v1"`
		case "anvil_nodeInfo":
			if !nodeInfo {
				w.WriteHeader(http.StatusNotFound)
				return
			}
			result = `{"currentBlockNumber":"0x1"}`
		case "anvil_setStorageAt":
			var slot, word string
			_ = json.Unmarshal(req.Params[1], &slot)
			_ = json.Unmarshal(req.Params[2], &word)
			storage = append(storage, slot+"="+word)
		case "eth_call":
			var msg struct{ Data string }
			_ = json.Unmarshal(req.Params[0], &msg)
			switch msg.Data[:10] {
			case "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("giver()"))[:4]):
				result = `"0x` + common.Bytes2Hex(common.LeftPadBytes(giver.Bytes(), 32)) + `"`
			case "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("taker()"))[:4]):
				result = `"0x` + common.Bytes2Hex(common.LeftPadBytes(taker.Bytes(), 32)) + `"`
			case "0x" + common.Bytes2Hex(crypto.Keccak256([]byte("ruleOf(address)"))[:4]):
				// trigger, target, guardedStock, active
				result = `"0x` + common.Bytes2Hex(append(append(append(
					common.LeftPadBytes(big.NewInt(1.15e18).Bytes(), 32), common.LeftPadBytes(big.NewInt(1.255e18).Bytes(), 32)...),
					common.LeftPadBytes([]byte{5}, 32)...), common.LeftPadBytes([]byte{1}, 32)...)) + `"`
			default:
				result = `"0x"`
			}
		case "eth_sendTransaction":
			var msg struct{ To, Data string }
			_ = json.Unmarshal(req.Params[0], &msg)
			sends = append(sends, sent{msg.To, msg.Data})
			result = `"0x` + strings.Repeat("ab", 32) + `"`
		case "eth_getTransactionReceipt":
			result = `{"transactionHash":"0x` + strings.Repeat("ab", 32) + `","transactionIndex":"0x0","blockHash":"0x` + strings.Repeat("cd", 32) +
				`","blockNumber":"0x1","from":"0x0000000000000000000000000000000000000001","to":"0x0000000000000000000000000000000000000002",` +
				`"cumulativeGasUsed":"0x1","gasUsed":"0x1","contractAddress":null,"logs":[],"logsBloom":"0x` + strings.Repeat("00", 256) +
				`","status":"0x1","effectiveGasPrice":"0x1","type":"0x0"}`
		}
		mu.Unlock()
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)

	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b02")
	trigger, target, allowance := big.NewInt(1.15e18), big.NewInt(1.255e18), big.NewInt(7e8)
	if err := fork.ArmGuard(context.Background(), client, cfg, borrower, trigger, target, allowance); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	defer mu.Unlock()

	base := new(big.Int).SetBytes(crypto.Keccak256(common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(21).Bytes(), 32)))
	words := []*big.Int{trigger, target, big.NewInt(5), big.NewInt(1)}
	if len(storage) != 4 {
		t.Fatalf("%d storage writes, want 4: %v", len(storage), storage)
	}
	for i, w := range words {
		slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(int64(i)))).Hex()
		if storage[i] != slot+"="+common.BigToHash(w).Hex() {
			t.Errorf("write %d is %s, want %s=%s", i, storage[i], slot, common.BigToHash(w).Hex())
		}
	}
	spokeAbi := "setUserPositionManager(address,bool)"
	want := []sent{
		{strings.ToLower(cfg.Spoke.Hex()), "0x" + common.Bytes2Hex(append(crypto.Keccak256([]byte(spokeAbi))[:4], append(common.LeftPadBytes(giver.Bytes(), 32), common.LeftPadBytes([]byte{1}, 32)...)...))},
		{strings.ToLower(cfg.Spoke.Hex()), "0x" + common.Bytes2Hex(append(crypto.Keccak256([]byte(spokeAbi))[:4], append(common.LeftPadBytes(taker.Bytes(), 32), common.LeftPadBytes([]byte{1}, 32)...)...))},
	}
	approve := append(crypto.Keccak256([]byte("approveWithdraw(address,uint256,address,uint256)"))[:4], common.LeftPadBytes(cfg.Spoke.Bytes(), 32)...)
	approve = append(approve, common.LeftPadBytes([]byte{5}, 32)...)
	approve = append(approve, common.LeftPadBytes(cfg.Guard.Bytes(), 32)...)
	approve = append(approve, common.LeftPadBytes(allowance.Bytes(), 32)...)
	want = append(want, sent{strings.ToLower(taker.Hex()), "0x" + common.Bytes2Hex(approve)})
	// The fourth transaction is the borrower's own setRule(trigger, target), so the guard emits RuleSet for the keeper.
	setRule, _ := cfg.GuardABI.Pack("setRule", trigger, target)
	want = append(want, sent{strings.ToLower(cfg.Guard.Hex()), "0x" + common.Bytes2Hex(setRule)})
	if len(sends) != 4 {
		t.Fatalf("%d transactions, want the three approvals and setRule", len(sends))
	}
	for i := range want {
		if !strings.EqualFold(sends[i].to, want[i].to) || sends[i].data != want[i].data {
			t.Errorf("transaction %d: to %s data %s, want to %s data %s", i, sends[i].to, sends[i].data, want[i].to, want[i].data)
		}
	}
}

func TestArmGuard_refusesMainnetMode(t *testing.T) {
	cfg := config.Config{Mode: config.ModeMainnet}
	if err := fork.ArmGuard(context.Background(), nil, cfg, common.Address{1}, big.NewInt(1), big.NewInt(2), big.NewInt(3)); err == nil {
		t.Fatal("arming ran in mainnet mode")
	}
}

// On the real guard of the fork: the rule written into storage reads back through ruleOf with each field in its place,
// and the guard accepts a protect preview for the loan. A change of the guard's storage layout fails here first.
func TestArmGuard_onFork_ruleReadsBackFieldByField_andProtectPreviewRuns(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatal(err)
	}
	trigger, target, allowance := big.NewInt(1.17e18), big.NewInt(1.31e18), big.NewInt(6e8)
	if err := fork.ArmGuard(ctx, client, cfg, borrower, trigger, target, allowance); err != nil {
		t.Fatal(err)
	}
	call := func(method string, args ...any) []byte {
		t.Helper()
		input, err := cfg.GuardABI.Pack(method, args...)
		if err != nil {
			t.Fatal(err)
		}
		var out hexutil.Bytes
		if err := client.CallContext(ctx, &out, "eth_call", map[string]any{"to": cfg.Guard, "data": hexutil.Bytes(input)}, "latest"); err != nil {
			t.Fatalf("%s: %v", method, err)
		}
		return out
	}
	rule := call("ruleOf", borrower)
	word := func(i int) *big.Int { return new(big.Int).SetBytes(rule[i*32 : (i+1)*32]) }
	if word(0).Cmp(trigger) != 0 || word(1).Cmp(target) != 0 || word(2).Int64() != 5 || word(3).Int64() != 1 {
		t.Errorf("rule words %v %v %v %v, want trigger %v target %v stock 5 active 1", word(0), word(1), word(2), word(3), trigger, target)
	}
	// previewProtect with the armed loan under its trigger: it answers with a plan (no revert).
	plan := call("previewProtect", borrower, false, loan.LargestRepay)
	if len(plan) < 32*12 {
		t.Errorf("previewProtect answered %d bytes, want a plan", len(plan))
	}
}

// A node that says "anvil" in its version but has no anvil_nodeInfo is refused before any write.
func TestArmGuard_refusesANodeWithoutAnvilNodeInfo(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	var writes int
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		result := `null`
		switch req.Method {
		case "web3_clientVersion":
			result = `"anvil/v1"`
		case "anvil_nodeInfo":
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32601,"message":"no such method"}}`))
			return
		default:
			writes++
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	if err := fork.ArmGuard(context.Background(), client, cfg, common.Address{1}, big.NewInt(1), big.NewInt(2), big.NewInt(3)); err == nil || writes != 0 {
		t.Fatalf("err %v, %d other calls: want a refusal before any write", err, writes)
	}
}
