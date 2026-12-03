package server_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

// guardRulesSlot is the storage slot of TutelaGuard._rules (forge inspect TutelaGuard storageLayout).
const guardRulesSlot = 21

// The guard route on the deployed fork guard, the path the page reads. A staged loan (health factor 1.105) with an
// active rule (trigger 1.15, NVDAc) is under its trigger, so the route asks the guard's previewProtect why protect
// would not run. The rule is written into the guard's storage: no approvals exist, so the guard refuses for a
// reason of its own. The route answers 200 with that decoded refusal, not a read error.
func TestGuardRoute_stagedLoanUnderItsTrigger_onFork_showsTheGuardsOwnRefusal(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	base := new(big.Int).SetBytes(crypto.Keccak256(
		common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(guardRulesSlot).Bytes(), 32)))
	rule := []*big.Int{big.NewInt(1.15e18), big.NewInt(1.255e18), big.NewInt(5), big.NewInt(1)}
	for i, word := range rule {
		slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(int64(i))))
		if err := client.CallContext(ctx, nil, "anvil_setStorageAt", cfg.GuardSetup, slot, common.BigToHash(word)); err != nil {
			t.Fatalf("write rule word %d: %v", i, err)
		}
	}
	var ruleOut hexutil.Bytes
	ruleOf := append(crypto.Keccak256([]byte("ruleOf(address)"))[:4], common.LeftPadBytes(borrower.Bytes(), 32)...)
	if err := client.CallContext(ctx, &ruleOut, "eth_call", map[string]any{"to": cfg.GuardSetup, "data": hexutil.Bytes(ruleOf)}, "latest"); err != nil {
		t.Fatalf("ruleOf: %v", err)
	}
	if len(ruleOut) != 128 || new(big.Int).SetBytes(ruleOut[96:128]).Int64() != 1 || new(big.Int).SetBytes(ruleOut[:32]).Cmp(rule[0]) != 0 {
		t.Fatalf("the written rule does not read back as active with trigger 1.15: %x", []byte(ruleOut))
	}

	code, body := get(t, server.New(cfg, loan.NewReader(client, cfg)), "/api/guard/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d, want 200: %s", code, body)
	}
	var out struct {
		HasLoan     bool   `json:"hasLoan"`
		StuckReason string `json:"stuckReason"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatalf("decode %q: %v", body, err)
	}
	if !out.HasLoan || out.StuckReason == "" || !strings.Contains(out.StuckReason, "(") {
		t.Fatalf("want the guard's decoded refusal for a loan under its trigger: %s", body)
	}
	t.Logf("stuckReason %s", out.StuckReason)
}

// The guard route when protect would run: the staged loan (1.105) has an active rule with trigger 1.15, the borrower
// has approved the Giver and the Taker and the guard's withdraw allowance. The guard's own previewProtect answers with a
// plan, and the route carries its repay and slice (the page's line after "Raise my trigger" is confirmed).
func TestGuardRoute_stagedLoanUnderItsTrigger_onFork_carriesTheGuardsOwnPlan(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	base := new(big.Int).SetBytes(crypto.Keccak256(
		common.LeftPadBytes(borrower.Bytes(), 32), common.LeftPadBytes(big.NewInt(guardRulesSlot).Bytes(), 32)))
	for i, word := range []*big.Int{big.NewInt(1.15e18), big.NewInt(1.255e18), big.NewInt(5), big.NewInt(1)} {
		slot := common.BigToHash(new(big.Int).Add(base, big.NewInt(int64(i))))
		if err := client.CallContext(ctx, nil, "anvil_setStorageAt", cfg.GuardSetup, slot, common.BigToHash(word)); err != nil {
			t.Fatalf("write rule word %d: %v", i, err)
		}
	}
	giver := common.HexToAddress("0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08")
	taker := common.HexToAddress("0x8481204E528735aF2F3391AD98f36E757A56D695")
	send := func(to common.Address, signature string, args ...[]byte) {
		t.Helper()
		data := crypto.Keccak256([]byte(signature))[:4]
		for _, a := range args {
			data = append(data, common.LeftPadBytes(a, 32)...)
		}
		var hash common.Hash
		if err := client.CallContext(ctx, &hash, "eth_sendTransaction", map[string]any{"from": borrower, "to": to, "data": hexutil.Bytes(data), "gas": "0x2dc6c0"}); err != nil {
			t.Fatalf("%s: %v", signature, err)
		}
	}
	one, ten := []byte{1}, new(big.Int).SetUint64(10e8).Bytes()
	send(cfg.Spoke, "setUserPositionManager(address,bool)", giver.Bytes(), one)
	send(cfg.Spoke, "setUserPositionManager(address,bool)", taker.Bytes(), one)
	send(taker, "approveWithdraw(address,uint256,address,uint256)", cfg.Spoke.Bytes(), big.NewInt(5).Bytes(), cfg.GuardSetup.Bytes(), ten)

	code, body := get(t, server.New(cfg, loan.NewReader(client, cfg)), "/api/guard/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	var out struct {
		StuckReason    string `json:"stuckReason"`
		ProtectPreview *struct {
			Repay string `json:"repay"`
			Slice string `json:"slice"`
		} `json:"protectPreview"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatalf("decode %q: %v", body, err)
	}
	if out.ProtectPreview == nil {
		t.Fatalf("want the guard's plan (stuck reason %q): %s", out.StuckReason, body)
	}
	repay, ok1 := new(big.Int).SetString(out.ProtectPreview.Repay, 10)
	slice, ok2 := new(big.Int).SetString(out.ProtectPreview.Slice, 10)
	if !ok1 || !ok2 || repay.Sign() <= 0 || slice.Sign() <= 0 || out.StuckReason != "" {
		t.Errorf("plan repay %s slice %s, stuck %q", out.ProtectPreview.Repay, out.ProtectPreview.Slice, out.StuckReason)
	}
	t.Logf("plan repay %s USDC units, slice %s NVDAc units", out.ProtectPreview.Repay, out.ProtectPreview.Slice)
}
