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
