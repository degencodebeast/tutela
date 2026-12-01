// Package forktest gives seam 2 tests a clean local copy of Base for each test.
package forktest

import (
	"context"
	"crypto/rand"
	"path/filepath"
	"runtime"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
)

// ForkRPC is the local Anvil fork started by scripts/start-fork.sh.
const ForkRPC = "http://127.0.0.1:8545"

// RepoRoot is the repository root, found from this file's location.
func RepoRoot() string {
	_, file, _, _ := runtime.Caller(0)
	return filepath.Join(filepath.Dir(file), "..", "..", "..")
}

// FreshAddress returns an address with no history on Base, so each test's loan starts empty.
func FreshAddress(t *testing.T) common.Address {
	t.Helper()
	var b [20]byte
	if _, err := rand.Read(b[:]); err != nil {
		t.Fatal(err)
	}
	return common.BytesToAddress(b[:])
}

// Setup connects to the fork, loads the shared config and takes a snapshot that is restored when the test ends.
// The guard must be deployed first with scripts/deploy-fork.sh.
func Setup(t *testing.T) (*rpc.Client, config.Config) {
	t.Helper()
	ctx := context.Background()
	client, err := rpc.DialContext(ctx, ForkRPC)
	if err != nil {
		t.Fatalf("dial fork: %v", err)
	}
	cfg, err := config.Load(RepoRoot())
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	var snapshot string
	if err := client.CallContext(ctx, &snapshot, "evm_snapshot"); err != nil {
		t.Fatalf("fork not reachable on %s (run scripts/start-fork.sh): %v", ForkRPC, err)
	}
	t.Cleanup(func() {
		var ok bool
		_ = client.CallContext(context.Background(), &ok, "evm_revert", snapshot)
		client.Close()
	})
	return client, cfg
}
