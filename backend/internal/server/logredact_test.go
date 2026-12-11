package server_test

import (
	"bytes"
	"errors"
	"log"
	"net/url"
	"strings"
	"testing"

	"tutela/backend/internal/redact"
	"tutela/backend/internal/server"
)

// A failed read is logged with its raw error. A Go *url.Error prints the node's whole address, and a node address can hold a key. The process writes its log
// through redact.EnvWriter (cmd/server), so no route may put an address, a host or a key in the log, whatever the error holds. The key here is a fake.
func TestEveryRouteThatLogsARawError_leavesNoNodeAddressOrKeyInTheLog(t *testing.T) {
	const node = "https://secret-node.example/v2/FAKEKEY12345?apikey=FAKEQUERY678"
	for _, n := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL", "TUTELA_LOG_RPC_URL"} {
		t.Setenv(n, "")
	}
	t.Setenv("TUTELA_SERVER_RPC_URL", "https://first-node.example/K0, "+node)
	leak := &url.Error{Op: "Post", URL: node, Err: errors.New("dial tcp: lookup secret-node.example: no such host")}

	var buf bytes.Buffer
	prev := log.Writer()
	log.SetOutput(redact.EnvWriter(&buf))
	t.Cleanup(func() { log.SetOutput(prev) })

	r := borrowReader{guardReader: guardReader{err: leak}}
	h := server.New(deployedCfg(), r)
	for _, path := range []string{
		"/api/loan/" + borrowerPath,
		"/api/health/" + borrowerPath,
		"/api/guard/" + borrowerPath,
		"/api/after/" + borrowerPath + "?action=withdraw&reserve=5&amount=1",
		"/api/after/" + borrowerPath + "?action=borrow&reserve=7&amount=1",
		"/api/borrow/" + borrowerPath,
		"/api/estimate/" + borrowerPath + "?reserve=5&trigger=1150000000000000000&target=1250000000000000000",
	} {
		get(t, h, path)
	}
	out := strings.ToLower(buf.String())
	if out == "" {
		t.Fatal("no log line was written: the test checks nothing")
	}
	for _, secret := range []string{"secret-node", "fakekey12345", "fakequery678", "first-node"} {
		if strings.Contains(out, secret) {
			t.Errorf("the log keeps %q: %s", secret, buf.String())
		}
	}
	if !strings.Contains(buf.String(), "[rpc]") {
		t.Errorf("no [rpc] marker: %s", buf.String())
	}
}
