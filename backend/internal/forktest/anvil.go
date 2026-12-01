package forktest

import (
	"context"
	"fmt"
	"net"
	"os/exec"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/rpc"
)

// UpstreamKey is the fake provider key in the fork source URL of DeadUpstreamFork.
const UpstreamKey = "SECRETKEY99"

// DeadUpstreamFork starts a plain local Anvil, an Anvil fork of it whose fork source URL carries
// UpstreamKey, then stops the plain one. Reads of state the fork has not cached then fail upstream, and
// Anvil puts the fork source URL into its JSON-RPC error. Returns the fork's RPC address. Local only.
func DeadUpstreamFork(t *testing.T) string {
	t.Helper()
	upstream, stopUpstream := startAnvil(t)
	fork, stopFork := startAnvil(t, "--fork-url", upstream+"/?key="+UpstreamKey)
	t.Cleanup(stopFork)
	stopUpstream()
	return fork
}

func startAnvil(t *testing.T, args ...string) (string, func()) {
	t.Helper()
	port := freePort(t)
	cmd := exec.Command("anvil", append([]string{"--quiet", "--host", "127.0.0.1", "--port", fmt.Sprint(port)}, args...)...)
	if err := cmd.Start(); err != nil {
		t.Fatalf("start anvil: %v", err)
	}
	stop := func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	}
	url := fmt.Sprintf("http://127.0.0.1:%d", port)
	for range 100 {
		client, err := rpc.Dial(url)
		if err == nil {
			var block string
			err = client.CallContext(context.Background(), &block, "eth_blockNumber")
			client.Close()
			if err == nil {
				return url, stop
			}
		}
		time.Sleep(100 * time.Millisecond)
	}
	stop()
	t.Fatalf("anvil on port %d did not start", port)
	return "", nil
}

func freePort(t *testing.T) int {
	t.Helper()
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	return l.Addr().(*net.TCPAddr).Port
}
