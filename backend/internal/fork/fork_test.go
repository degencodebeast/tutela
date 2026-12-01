package fork_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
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
	_, keeperErr := keeper.ProtectOnce(ctx, client, cfg, borrower)
	for name, err := range map[string]error{"stage": stageErr, "keeper": keeperErr} {
		if err == nil {
			t.Errorf("%s: no error with the chain unreadable", name)
		} else if strings.Contains(err.Error(), forktest.UpstreamKey) {
			t.Errorf("%s: error carries the fork source key: %s", name, strings.ReplaceAll(err.Error(), forktest.UpstreamKey, "<KEY>"))
		}
	}
}
