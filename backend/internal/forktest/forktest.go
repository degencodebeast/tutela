// Package forktest gives seam 2 tests a clean local copy of Base for each test.
package forktest

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"path/filepath"
	"regexp"
	"runtime"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
)

// forkPortPattern is the fork port rule of scripts/fork-port.sh: 8545, or 8600 to 8699 (a ticket forks on 8600 plus its number).
var forkPortPattern = regexp.MustCompile(`^(8545|86[0-9][0-9])$`)

// forkRPCFromPort builds the fork address from a FORK_PORT value. Unset or empty means 8545. The value is matched
// against the rule before any use; the host 127.0.0.1 is written here.
func forkRPCFromPort(port string) (string, error) {
	if port == "" {
		port = "8545"
	}
	if !forkPortPattern.MatchString(port) {
		return "", errors.New("FORK_PORT must be unset, 8545, or a number from 8600 to 8699")
	}
	return "http://127.0.0.1:" + port, nil
}

// ForkRPC is the local Anvil fork started by scripts/start-fork.sh, on the port in FORK_PORT.
func ForkRPC() (string, error) { return forkRPCFromPort(os.Getenv("FORK_PORT")) }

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
	forkRPC, err := ForkRPC()
	if err != nil {
		t.Fatal(err)
	}
	client, err := rpc.DialContext(ctx, forkRPC)
	if err != nil {
		t.Fatalf("dial fork: %v", err)
	}
	cfg, err := config.Load(RepoRoot())
	if err != nil {
		t.Fatalf("load config: %v", err)
	}
	var snapshot string
	if err := client.CallContext(ctx, &snapshot, "evm_snapshot"); err != nil {
		t.Fatalf("fork not reachable on %s (run scripts/start-fork.sh): %v", forkRPC, err)
	}
	t.Cleanup(func() {
		var ok bool
		_ = client.CallContext(context.Background(), &ok, "evm_revert", snapshot)
		client.Close()
	})
	return client, cfg
}
