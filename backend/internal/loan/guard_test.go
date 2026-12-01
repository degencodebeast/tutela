package loan_test

import (
	"context"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/ethclient"

	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
)

// Screen honesty: with no guard code at the configured address, an eth_call "succeeds", so the protect
// check would look live. Server, keeper and stage refuse to start instead.
func TestRequireGuard_addressWithoutCode_refuses(t *testing.T) {
	client, cfg := forktest.Setup(t)
	cfg.Guard = forktest.FreshAddress(t)

	err := loan.RequireGuard(context.Background(), ethclient.NewClient(client), cfg)
	if err == nil || !strings.Contains(err.Error(), "guard not deployed (run scripts/deploy-fork.sh)") {
		t.Errorf("err = %v, want a guard-not-deployed error", err)
	}
}

func TestRequireGuard_deployedGuard_passes(t *testing.T) {
	client, cfg := forktest.Setup(t)
	if err := loan.RequireGuard(context.Background(), ethclient.NewClient(client), cfg); err != nil {
		t.Errorf("deployed guard %s refused: %v", cfg.Guard.Hex(), err)
	}
}
