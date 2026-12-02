package forktest

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The fork port rule is the same as scripts/fork-port.sh: unset is 8545; set but empty is refused (Q44c); otherwise
// 8545 or 8600 to 8699. The bad values come from the list the shell and Solidity tests read too.
func TestForkRPCFromPort(t *testing.T) {
	cases := []struct {
		value   string
		set     bool
		want    string
		wantErr string
	}{
		{"", false, "http://127.0.0.1:8545", ""},
		{"8545", true, "http://127.0.0.1:8545", ""},
		{"8600", true, "http://127.0.0.1:8600", ""},
		{"8699", true, "http://127.0.0.1:8699", ""},
		{"", true, "", "FORK_PORT is set but empty; unset it to use 8545"},
		{"8600\n", true, "", "FORK_PORT must be"},
		{"+8600", true, "", "FORK_PORT must be"},
		{"0x2198", true, "", "FORK_PORT must be"},
		{"a[$(touch /tmp/pwn)]", true, "", "FORK_PORT must be"},
	}
	for _, c := range cases {
		got, err := forkRPCFromPort(c.value, c.set)
		if c.wantErr == "" && (err != nil || got != c.want) {
			t.Errorf("forkRPCFromPort(%q, %v) = %q, %v; want %q", c.value, c.set, got, err, c.want)
		}
		if c.wantErr != "" && (err == nil || !strings.Contains(err.Error(), c.wantErr) || got != "") {
			t.Errorf("forkRPCFromPort(%q, %v) = %q, %v; want an error with %q", c.value, c.set, got, err, c.wantErr)
		}
	}
}

func TestForkRPCRefusesTheSharedBadValues(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(RepoRoot(), "scripts", "fork-port-bad-values.txt"))
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(strings.TrimSuffix(string(raw), "\n"), "\n")
	if len(lines) < 6 {
		t.Fatalf("the shared bad-value list has %d values, want at least 6", len(lines))
	}
	for _, v := range lines {
		if got, err := forkRPCFromPort(v, true); err == nil {
			t.Errorf("shared bad value %q accepted as %q", v, got)
		}
	}
}

func lockWith(t *testing.T, dir, name, owner string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, name), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name, "owner"), []byte(owner+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
}

// A Go fork test runs only on its own fork port, or on 8545 while the caller holds HEAVY.lock or REHEARSAL.lock.
func TestForkAccess(t *testing.T) {
	locks := t.TempDir()

	// Own port (a per-ticket port): allowed with no lock.
	if err := checkForkAccess("8629", "", locks); err != nil {
		t.Errorf("own port refused: %v", err)
	}
	// 8545 with no lock: refused, and the refusal says why.
	err := checkForkAccess("8545", "ticket-29", locks)
	if err == nil || !strings.Contains(err.Error(), "own fork port") || !strings.Contains(err.Error(), "HEAVY.lock") {
		t.Errorf("8545 without a lock: err = %v, want a refusal that names the own port and the lock", err)
	}
	// 8545 with a lock that names someone else: refused.
	lockWith(t, locks, "HEAVY.lock", "ticket-08 2026-12-02T10:00:00Z")
	if err := checkForkAccess("8545", "ticket-29", locks); err == nil {
		t.Error("8545 with another job's lock accepted")
	}
	// 8545 with no caller name: refused even when a lock exists.
	if err := checkForkAccess("8545", "", locks); err == nil {
		t.Error("8545 with no TUTELA_LOCK_OWNER accepted")
	}
	// 8545 with HEAVY.lock naming the caller: allowed.
	lockWith(t, locks, "HEAVY.lock", "ticket-29 2026-12-02T10:00:00Z")
	if err := checkForkAccess("8545", "ticket-29", locks); err != nil {
		t.Errorf("8545 with the caller's HEAVY.lock refused: %v", err)
	}
	// 8545 with REHEARSAL.lock naming the caller: allowed.
	other := t.TempDir()
	lockWith(t, other, "REHEARSAL.lock", "ticket-29")
	if err := checkForkAccess("8545", "ticket-29", other); err != nil {
		t.Errorf("8545 with the caller's REHEARSAL.lock refused: %v", err)
	}
	// A caller name that is only a prefix of the owner's does not count (ticket-2 is not ticket-29).
	if err := checkForkAccess("8545", "ticket-2", locks); err == nil {
		t.Error("a prefix of the owner name accepted")
	}
}
