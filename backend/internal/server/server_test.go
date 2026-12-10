package server_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type loanResponse struct {
	Address      string `json:"address"`
	Mode         string `json:"mode"`
	Label        string `json:"label"`
	HasLoan      bool   `json:"hasLoan"`
	HealthFactor string `json:"healthFactor"`
	Receipts     []struct {
		TxHash       string `json:"txHash"`
		Caller       string `json:"caller"`
		HealthFactor string `json:"healthFactor"`
	} `json:"receipts"`
	ProtectCheck struct {
		WouldSucceed bool   `json:"wouldSucceed"`
		RevertReason string `json:"revertReason"`
	} `json:"protectCheck"`
}

func get(t *testing.T, h http.Handler, path string) (int, string) {
	t.Helper()
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodGet, path, nil))
	body, _ := io.ReadAll(w.Result().Body)
	return w.Code, string(body)
}

func decode(t *testing.T, body string) loanResponse {
	t.Helper()
	var r loanResponse
	if err := json.Unmarshal([]byte(body), &r); err != nil {
		t.Fatalf("decode %q: %v", body, err)
	}
	return r
}

func TestLoanRoute_stagedLoanUnderTrigger_showsHealthFactorAndProtectWouldSucceed(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	h := server.New(cfg, loan.NewReader(client, cfg))

	code, body := get(t, h, "/api/loan/"+borrower.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, body)
	}
	r := decode(t, body)
	if !r.HasLoan || r.HealthFactor != "1.10" {
		t.Errorf("hasLoan=%v healthFactor=%q, want true and 1.10 (the staged value)", r.HasLoan, r.HealthFactor)
	}
	if r.Mode != "fork" || r.Label != "Replay on a copy of Base" {
		t.Errorf("mode=%q label=%q", r.Mode, r.Label)
	}
	if !r.ProtectCheck.WouldSucceed || len(r.Receipts) != 0 {
		t.Errorf("before protect: protectCheck=%+v receipts=%d", r.ProtectCheck, len(r.Receipts))
	}
}

func TestLoanRoute_afterKeeperProtect_listsTheGuardsReceipt(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	rig := keepertest.New(t, client, cfg)
	if err := rig.TickUntil(ctx, borrower, keeper.KindProtected, 12); err != nil { // a send is mined by the next block
		t.Fatalf("keeper: %v", err)
	}

	reader := loan.NewReader(client, cfg)
	if err := reader.EnableHistory(loan.HistoryOptions{}).Sync(ctx); err != nil { // the page reads receipts from the log index
		t.Fatalf("log index: %v", err)
	}
	_, body := get(t, server.New(cfg, reader), "/api/loan/"+borrower.Hex())
	r := decode(t, body)
	if len(r.Receipts) != 1 {
		t.Fatalf("receipts %d, want 1: %s", len(r.Receipts), body)
	}
	got := r.Receipts[0]
	// The receipt carries the health factor after the protect: above the 1.10 it was staged at and above the 1.15 trigger.
	if !strings.EqualFold(got.Caller, rig.Address.Hex()) || got.HealthFactor <= "1.15" || got.HealthFactor == "1.10" {
		t.Errorf("receipt %+v, want a receipt from the keeper at a health factor after of more than 1.15", got)
	}
}

func TestLoanRoute_addressWithNoLoan_showsTheGuardsRefusal(t *testing.T) {
	client, cfg := forktest.Setup(t)
	nobody := common.HexToAddress("0x000000000000000000000000000000000000dEaD")

	code, body := get(t, server.New(cfg, loan.NewReader(client, cfg)), "/api/loan/"+nobody.Hex())
	if code != http.StatusOK {
		t.Fatalf("status %d, body %s", code, body)
	}
	r := decode(t, body)
	if r.HasLoan || r.ProtectCheck.WouldSucceed || !strings.HasPrefix(r.ProtectCheck.RevertReason, "RuleOff(") {
		t.Errorf("hasLoan=%v protectCheck=%+v, want no loan and the guard's RuleOff refusal (no rule on)", r.HasLoan, r.ProtectCheck)
	}
}

func TestLoanRoute_badAddress_is400(t *testing.T) {
	_, cfg := forktest.Setup(t)
	code, _ := get(t, server.New(cfg, nil), "/api/loan/not-an-address")
	if code != http.StatusBadRequest {
		t.Errorf("status %d, want 400", code)
	}
}

// R34: the RPC address, which carries the provider key, never reaches a response, even when the read fails.
func TestLoanRoute_rpcFailure_neverEchoesRpcURL(t *testing.T) {
	_, cfg := forktest.Setup(t)
	const secret = "SECRET-KEY-9f8e7d"
	reader, err := loan.Dial(context.Background(), "http://127.0.0.1:1/"+secret, cfg)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	code, body := get(t, server.New(cfg, reader), "/api/loan/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway {
		t.Errorf("status %d, want 502", code)
	}
	if strings.Contains(body, secret) || strings.Contains(body, "127.0.0.1:1") {
		t.Errorf("response leaks the RPC address: %s", body)
	}
}

// R34 in the server log: a transport failure (here a DNS failure for an uppercase-scheme URL) must not put
// any part of the RPC address, host included, into a log line.
func TestLoanRoute_rpcDNSFailure_logLineHasNoRpcAddress(t *testing.T) {
	_, cfg := forktest.Setup(t)
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	reader, err := loan.Dial(context.Background(), "HTTPS://secretname-abc123.invalid/v2/SECRETKEY", cfg)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	code, body := get(t, server.New(cfg, reader), "/api/loan/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway {
		t.Errorf("status %d, want 502", code)
	}
	for _, part := range []string{"secretname-abc123", "SECRETKEY"} {
		if strings.Contains(logs.String(), part) || strings.Contains(body, part) {
			t.Errorf("log or response carries %q: log %q, body %q", part, logs.String(), body)
		}
	}
}

// R34 for the fork source: when the fork's upstream fails, Anvil puts the upstream URL (with its key) into
// its JSON-RPC error. Neither the log line nor the response may carry it.
func TestLoanRoute_forkUpstreamFailure_logAndBodyHaveNoForkSource(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	var logs bytes.Buffer
	log.SetOutput(&logs)
	t.Cleanup(func() { log.SetOutput(os.Stderr) })

	reader, err := loan.Dial(context.Background(), forktest.DeadUpstreamFork(t), cfg)
	if err != nil {
		t.Fatalf("dial: %v", err)
	}
	code, body := get(t, server.New(cfg, reader), "/api/loan/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway {
		t.Errorf("status %d, want 502: %s", code, body)
	}
	if strings.Contains(logs.String(), forktest.UpstreamKey) || strings.Contains(body, forktest.UpstreamKey) {
		t.Errorf("fork source key leaked: log %q, body %q", strings.ReplaceAll(logs.String(), forktest.UpstreamKey, "<KEY>"), body)
	}
}
