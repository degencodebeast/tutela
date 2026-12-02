// Package forktest gives seam 2 tests a clean local copy of Base for each test.
package forktest

import (
	"context"
	"crypto/rand"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"runtime"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
)

// forkPortPattern is the fork port rule of scripts/fork-port.sh: 8545, or 8600 to 8699 (a ticket forks on 8600 plus its number).
var forkPortPattern = regexp.MustCompile(`^(8545|86[0-9][0-9])$`)

// forkRPCFromPort builds the fork address from FORK_PORT: set says whether the variable is set at all. Unset means 8545;
// set but empty is refused (Q44c); any other value must match the rule before it is used. The host 127.0.0.1 is written here.
func forkRPCFromPort(port string, set bool) (string, error) {
	if !set {
		port = "8545"
	} else if port == "" {
		return "", errors.New("FORK_PORT is set but empty; unset it to use 8545")
	}
	if !forkPortPattern.MatchString(port) {
		return "", errors.New("FORK_PORT must be unset, 8545, or a number from 8600 to 8699")
	}
	return "http://127.0.0.1:" + port, nil
}

// ForkRPC is the local Anvil fork started by scripts/start-fork.sh, on the port in FORK_PORT.
func ForkRPC() (string, error) {
	port, set := os.LookupEnv("FORK_PORT")
	return forkRPCFromPort(port, set)
}

// checkForkAccess says whether a Go fork test may use the fork. A test on its own fork port (a per-ticket port, not
// 8545) may. On 8545 only a caller named in HEAVY.lock or REHEARSAL.lock may; the caller's name is TUTELA_LOCK_OWNER and
// must be the first word of the lock's owner file. Anything else is refused with the reason.
func checkForkAccess(port, owner, locksDir string) error {
	if port != "8545" {
		return nil
	}
	if owner != "" {
		for _, name := range []string{"HEAVY.lock", "REHEARSAL.lock"} {
			raw, err := os.ReadFile(filepath.Join(locksDir, name, "owner"))
			if err != nil {
				continue
			}
			if fields := strings.Fields(string(raw)); len(fields) > 0 && fields[0] == owner {
				return nil
			}
		}
	}
	return errors.New("refusing to run Go fork tests on the shared fork at 8545: use your own fork port " +
		"(FORK_PORT=86NN, see scripts/fork-port.sh), or hold HEAVY.lock or REHEARSAL.lock with TUTELA_LOCK_OWNER set to " +
		"the first word of its owner file")
}

// locksDir is where HEAVY.lock and REHEARSAL.lock live: the .worktrees folder next to the shared git directory.
func locksDir() string {
	out, err := exec.Command("git", "-C", RepoRoot(), "rev-parse", "--git-common-dir").Output()
	if err != nil {
		return ""
	}
	common := strings.TrimSpace(string(out))
	if !filepath.IsAbs(common) {
		common = filepath.Join(RepoRoot(), common)
	}
	return filepath.Join(common, "..", ".worktrees")
}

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
	port := strings.TrimPrefix(forkRPC, "http://127.0.0.1:")
	if err := checkForkAccess(port, os.Getenv("TUTELA_LOCK_OWNER"), locksDir()); err != nil {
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
