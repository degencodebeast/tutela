package loan

import (
	"context"
	"net/http"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/nodeguard"
)

// The health page's node requests, with the batching the server runs in front of the node.
func healthRequests(t *testing.T, n *guardNode) (HealthView, int) {
	t.Helper()
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	batched := func(next http.RoundTripper) http.RoundTripper {
		return nodeguard.New(next, nodeguard.Options{Batch: &nodeguard.BatchOptions{Window: 3 * time.Millisecond, Batchable: NewBatchable(cfg.GuardABI)}})
	}
	var v HealthView
	calls := n.countAll(t, batched, func(r *Reader) error {
		var err error
		v, err = r.ReadHealth(context.Background(), common.HexToAddress("0xb0b"))
		return err
	})
	return v, calls
}

// A loan with a guard on: the health answer carries the guard's own trigger and target, read with the account data at no extra node request (7 before).
func TestReadHealth_carriesTheGuardRule_atNoExtraNodeRequest(t *testing.T) {
	v, calls := healthRequests(t, &guardNode{sliceCap: 5_000_000, healthE2: 130})
	t.Logf("health read: %d node requests with batching", calls)
	if v.Rule == nil || v.Rule.Trigger.String() != "1150000000000000000" || v.Rule.Target.String() != "1250000000000000000" {
		t.Errorf("rule %+v: want the guard's trigger 1.15 and target 1.25", v.Rule)
	}
	if calls > 7 {
		t.Errorf("health read: %d node requests, want at most 7", calls)
	}
}

// No guard on (no rule, or a rule switched off): no rule, so the page shows no trigger and target of its own.
func TestReadHealth_noGuardOn_noRule(t *testing.T) {
	v, _ := healthRequests(t, &guardNode{sliceCap: 5_000_000, healthE2: 130, ruleOff: true})
	if !v.HasLoan || v.Rule != nil {
		t.Errorf("got %+v: want a loan with no rule", v)
	}
}
