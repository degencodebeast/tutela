package keeper_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/keeper"
)

func TestProtectOnce_noLoan_reportsRevertReasonAndSendsNothing(t *testing.T) {
	client, cfg := forktest.Setup(t)
	ctx := context.Background()
	eth := ethclient.NewClient(client)
	nonceBefore, err := eth.NonceAt(ctx, fork.KeeperAccount, nil)
	if err != nil {
		t.Fatal(err)
	}

	result, err := keeper.ProtectOnce(ctx, client, cfg, common.HexToAddress("0x000000000000000000000000000000000000dEaD"))
	if err != nil {
		t.Fatalf("keeper: %v", err)
	}
	if !strings.HasPrefix(result.RevertReason, "NoLoan(") || result.TxHash != (common.Hash{}) {
		t.Errorf("result %+v, want a NoLoan revert and no transaction", result)
	}
	nonceAfter, _ := eth.NonceAt(ctx, fork.KeeperAccount, nil)
	if nonceAfter != nonceBefore {
		t.Errorf("keeper nonce %d -> %d: a call that would fail was sent", nonceBefore, nonceAfter)
	}
}
