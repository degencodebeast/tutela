package loan_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// A chain read failure is not a revert: the page must not say "Protect would revert", and the error must not
// carry the fork source.
func TestSimulateProtect_chainReadFailure_isAnErrorNotARevert(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	client, err := rpc.Dial(forktest.DeadUpstreamFork(t))
	if err != nil {
		t.Fatal(err)
	}
	reason, err := loan.SimulateProtect(context.Background(), ethclient.NewClient(client), cfg, common.Address{},
		common.HexToAddress("0x000000000000000000000000000000000000dEaD"))
	if err == nil {
		t.Fatalf("chain unreadable, yet no error; reason %q", reason)
	}
	if strings.Contains(err.Error(), forktest.UpstreamKey) {
		t.Errorf("error carries the fork source key")
	}
}

func TestRequireGuard_chainReadFailure_errorHasNoForkSource(t *testing.T) {
	cfg, err := config.Load(forktest.RepoRoot())
	if err != nil {
		t.Fatal(err)
	}
	client, err := rpc.Dial(forktest.DeadUpstreamFork(t))
	if err != nil {
		t.Fatal(err)
	}
	err = loan.RequireGuard(context.Background(), ethclient.NewClient(client), cfg)
	if err == nil || strings.Contains(err.Error(), forktest.UpstreamKey) {
		t.Errorf("err = %q, want an error without the fork source key", strings.ReplaceAll(errText(err), forktest.UpstreamKey, "<KEY>"))
	}
}

func errText(err error) string {
	if err == nil {
		return "<nil>"
	}
	return err.Error()
}
