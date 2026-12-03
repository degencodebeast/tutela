package fork_test

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
	"tutela/backend/internal/loan"
)

// The stage and keeper commands print these errors; they must not carry the fork source.
func TestStageAndKeeper_chainReadFailure_errorsHaveNoForkSource(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	client, err := rpc.Dial(forktest.DeadUpstreamFork(t))
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	borrower := common.HexToAddress("0x000000000000000000000000000000000000dEaD")

	_, stageErr := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, borrower, fork.StagedHealthFactor)
	var keeperErr error
	if rig, err := keepertest.Build(ctx, client, cfg, t.TempDir(), keeper.DefaultSettings(), nil, nil); err != nil {
		keeperErr = err
	} else {
		_, keeperErr = rig.Chain.Simulate(ctx, borrower, false, loan.LargestRepay)
	}
	for name, err := range map[string]error{"stage": stageErr, "keeper": keeperErr} {
		if err == nil {
			t.Errorf("%s: no error with the chain unreadable", name)
		} else if strings.Contains(err.Error(), forktest.UpstreamKey) {
			t.Errorf("%s: error carries the fork source key: %s", name, strings.ReplaceAll(err.Error(), forktest.UpstreamKey, "<KEY>"))
		}
	}
}

// fakeNode answers the JSON-RPC calls Send makes. The receipt appears receiptAfter after the send; status is the receipt status.
func fakeNode(t *testing.T, version string, receiptAfter time.Duration, status string) *rpc.Client {
	t.Helper()
	var sentAt atomic.Int64
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var result string
		switch req.Method {
		case "web3_clientVersion":
			result = `"` + version + `"`
		case "eth_sendTransaction":
			sentAt.Store(time.Now().UnixNano())
			result = `"0x` + strings.Repeat("ab", 32) + `"`
		case "eth_getTransactionReceipt":
			if time.Since(time.Unix(0, sentAt.Load())) < receiptAfter {
				result = `null`
			} else {
				result = `{"transactionHash":"0x` + strings.Repeat("ab", 32) + `","transactionIndex":"0x0","blockHash":"0x` + strings.Repeat("cd", 32) +
					`","blockNumber":"0x1","from":"0x0000000000000000000000000000000000000001","to":"0x0000000000000000000000000000000000000002",` +
					`"cumulativeGasUsed":"0x1","gasUsed":"0x1","contractAddress":null,"logs":[],"logsBloom":"0x` + strings.Repeat("00", 256) +
					`","status":"` + status + `","effectiveGasPrice":"0x1","type":"0x0"}`
			}
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(srv.Close)
	client, err := rpc.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(client.Close)
	return client
}

var (
	sender   = common.HexToAddress("0x0000000000000000000000000000000000000001")
	receiver = common.HexToAddress("0x0000000000000000000000000000000000000002")
)

func TestSendWait_receiptBeforeCap_succeeds(t *testing.T) {
	client := fakeNode(t, "anvil/v1", 100*time.Millisecond, "0x1")
	_, err := fork.SendWait(context.Background(), client, sender, receiver, nil, fork.Wait{Interval: 10 * time.Millisecond, Cap: 500 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
}

func TestSendWait_receiptAfterCap_failsWithWaitedTime(t *testing.T) {
	client := fakeNode(t, "anvil/v1", 300*time.Millisecond, "0x1")
	start := time.Now()
	_, err := fork.SendWait(context.Background(), client, sender, receiver, nil, fork.Wait{Interval: 10 * time.Millisecond, Cap: 200 * time.Millisecond})
	if err == nil {
		t.Fatal("no error with the receipt after the cap")
	}
	if !errors.Is(err, context.DeadlineExceeded) || !strings.Contains(err.Error(), "no receipt") || !strings.Contains(err.Error(), "waited") {
		t.Errorf("error does not name a missing receipt, the wait and the deadline: %v", err)
	}
	if time.Since(start) > 280*time.Millisecond {
		t.Errorf("waited past the cap: %v", time.Since(start))
	}
}

func TestSendWait_callerDeadlineShorterThanCap_winsOverCap(t *testing.T) {
	client := fakeNode(t, "anvil/v1", time.Hour, "0x1")
	ctx, cancel := context.WithTimeout(context.Background(), 150*time.Millisecond)
	defer cancel()
	start := time.Now()
	_, err := fork.SendWait(ctx, client, sender, receiver, nil, fork.Wait{Interval: 10 * time.Millisecond, Cap: 10 * time.Second})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("want a deadline error, got %v", err)
	}
	if time.Since(start) > time.Second {
		t.Errorf("waited past the caller deadline: %v", time.Since(start))
	}
}

func TestSendWait_cancel_stopsAtOnceNotAtNextTick(t *testing.T) {
	client := fakeNode(t, "anvil/v1", time.Hour, "0x1")
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(50*time.Millisecond, cancel)
	start := time.Now()
	_, err := fork.SendWait(ctx, client, sender, receiver, nil, fork.Wait{Interval: 5 * time.Second, Cap: 10 * time.Second})
	if !errors.Is(err, context.Canceled) || !strings.Contains(err.Error(), "waited") {
		t.Fatalf("want a cancel error naming the wait, got %v", err)
	}
	if time.Since(start) > time.Second {
		t.Errorf("did not stop at once: %v", time.Since(start))
	}
}

func TestSendWait_revertedReceipt_failsAtOnceNotAtCap(t *testing.T) {
	client := fakeNode(t, "anvil/v1", 0, "0x0")
	start := time.Now()
	_, err := fork.SendWait(context.Background(), client, sender, receiver, nil, fork.Wait{Interval: 10 * time.Millisecond, Cap: 5 * time.Second})
	if err == nil || !strings.Contains(err.Error(), "reverted") || strings.Contains(err.Error(), "no receipt") {
		t.Fatalf("want a reverted error, got %v", err)
	}
	if time.Since(start) > time.Second {
		t.Errorf("reverted receipt waited: %v", time.Since(start))
	}
}

func TestSend_nonAnvilNode_refuses(t *testing.T) {
	client := fakeNode(t, "Geth/v1.14", 0, "0x1")
	_, err := fork.Send(context.Background(), client, sender, receiver, nil)
	if err == nil || !strings.Contains(err.Error(), "not a local Anvil fork") {
		t.Fatalf("want the non-Anvil refusal, got %v", err)
	}
}

func TestSendWait_zeroInterval_usesDefaultAndDoesNotPanic(t *testing.T) {
	client := fakeNode(t, "anvil/v1", 0, "0x1")
	if _, err := fork.SendWait(context.Background(), client, sender, receiver, nil, fork.Wait{Cap: 200 * time.Millisecond}); err != nil {
		t.Fatal(err)
	}
	client = fakeNode(t, "anvil/v1", time.Hour, "0x1")
	_, err := fork.SendWait(context.Background(), client, sender, receiver, nil, fork.Wait{Interval: -1, Cap: 150 * time.Millisecond})
	if !errors.Is(err, context.DeadlineExceeded) {
		t.Fatalf("want a deadline error, got %v", err)
	}
}
