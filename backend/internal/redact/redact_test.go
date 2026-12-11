package redact_test

import (
	"bytes"
	"errors"
	"net/url"
	"strings"
	"testing"

	"tutela/backend/internal/redact"
)

func TestWriter_removesRpcURLHostPathAndKey(t *testing.T) {
	const rpcURL = "HTTPS://Secret-Host.example/v2/PATHKEY?key=QUERYKEY"
	goURLErr := (&url.Error{Op: "Post", URL: "https://Secret-Host.example/v2/PATHKEY?key=QUERYKEY",
		Err: errors.New("dial tcp: lookup Secret-Host.example: no such host")}).Error()
	anvilUpstream := "failed to get account: error sending request for url (https://secret-host.example/v2/PATHKEY?key=QUERYKEY); client error (Connect)"

	var out bytes.Buffer
	w := redact.Writer(&out, rpcURL)
	for _, line := range []string{goURLErr, anvilUpstream, rpcURL} {
		if _, err := w.Write([]byte(line + "\n")); err != nil {
			t.Fatal(err)
		}
	}

	got := strings.ToLower(out.String())
	for _, secret := range []string{"secret-host", "pathkey", "querykey"} {
		if strings.Contains(got, secret) {
			t.Errorf("output keeps %q: %s", secret, out.String())
		}
	}
	if !strings.Contains(out.String(), "[rpc]") {
		t.Errorf("output has no [rpc] marker: %s", out.String())
	}
}

// The server reads TUTELA_SERVER_RPC_URL and the keeper reads TUTELA_KEEPER_RPC_URL. The writer a binary
// builds from its environment must hide whichever of the RPC variables is set.
func TestEnvWriter_hidesEachRPCVariable(t *testing.T) {
	cases := []struct{ name, env, secretHost, secretKey string }{
		{"server", "TUTELA_SERVER_RPC_URL", "server-node.example", "SRVKEY1"},
		{"keeper", "TUTELA_KEEPER_RPC_URL", "keeper-node.example", "KPRKEY2"},
		{"shared", "TUTELA_RPC_URL", "shared-node.example", "SHRKEY3"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			for _, n := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL"} {
				t.Setenv(n, "")
			}
			t.Setenv(c.env, "https://"+c.secretHost+"/v2/"+c.secretKey)
			leak := (&url.Error{Op: "Post", URL: "https://" + c.secretHost + "/v2/" + c.secretKey,
				Err: errors.New("dial tcp: lookup " + c.secretHost + ": no such host")}).Error()

			var out bytes.Buffer
			if _, err := redact.EnvWriter(&out).Write([]byte(leak + "\n")); err != nil {
				t.Fatal(err)
			}
			got := strings.ToLower(out.String())
			for _, s := range []string{c.secretHost, c.secretKey} {
				if strings.Contains(got, strings.ToLower(s)) {
					t.Errorf("output keeps %q: %s", s, out.String())
				}
			}
		})
	}
}

// One process holds one URL, but if both are ever present neither may leak.
func TestEnvWriter_hidesBothWhenBothSet(t *testing.T) {
	t.Setenv("TUTELA_RPC_URL", "")
	t.Setenv("TUTELA_SERVER_RPC_URL", "https://a-node.example/v2/AKEY")
	t.Setenv("TUTELA_KEEPER_RPC_URL", "https://b-node.example/v2/BKEY")
	var out bytes.Buffer
	_, _ = redact.EnvWriter(&out).Write([]byte("get https://a-node.example/v2/AKEY and https://b-node.example/v2/BKEY\n"))
	for _, s := range []string{"a-node", "akey", "b-node", "bkey"} {
		if strings.Contains(strings.ToLower(out.String()), s) {
			t.Errorf("output keeps %q: %s", s, out.String())
		}
	}
}

// The optional log-only node address (TUTELA_LOG_RPC_URL) never reaches a log line either.
func TestEnvWriter_hidesTheLogRPCAddress(t *testing.T) {
	for _, n := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL"} {
		t.Setenv(n, "")
	}
	t.Setenv("TUTELA_LOG_RPC_URL", "https://logs-node.example/v2/LOGKEY9")
	var out bytes.Buffer
	_, _ = redact.EnvWriter(&out).Write([]byte("Post https://logs-node.example/v2/LOGKEY9: dial tcp: lookup logs-node.example\n"))
	for _, s := range []string{"logs-node", "logkey9"} {
		if strings.Contains(strings.ToLower(out.String()), s) {
			t.Errorf("output keeps %q: %s", s, out.String())
		}
	}
}

// TUTELA_LOG_RPC_URL is a comma-separated list. Each item alone is hidden in a log line, not only the whole value.
func TestEnvWriter_hidesEachItemOfTheLogRPCList(t *testing.T) {
	for _, n := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL"} {
		t.Setenv(n, "")
	}
	t.Setenv("TUTELA_LOG_RPC_URL", "https://one-node.example/v2/ONEKEY1, https://two-node.example/v2/TWOKEY2")
	for _, line := range []string{"Post https://one-node.example/v2/ONEKEY1: refused", "dial two-node.example: lookup failed /v2/TWOKEY2"} {
		var out bytes.Buffer
		_, _ = redact.EnvWriter(&out).Write([]byte(line + "\n"))
		for _, s := range []string{"one-node", "onekey1", "two-node", "twokey2"} {
			if strings.Contains(strings.ToLower(out.String()), s) {
				t.Errorf("output keeps %q: %s", s, out.String())
			}
		}
	}
}

// TUTELA_SERVER_RPC_URL is an ordered list: a log line holds one address, so each address alone must be hidden, with a fake key in each.
func TestEnvWriter_hidesEachAddressOfTheServerList(t *testing.T) {
	for _, n := range []string{"TUTELA_SERVER_RPC_URL", "TUTELA_KEEPER_RPC_URL", "TUTELA_RPC_URL"} {
		t.Setenv(n, "")
	}
	t.Setenv("TUTELA_SERVER_RPC_URL", "https://node-a.example/v2/FAKEKEYAAA, https://node-b.example/rpc?apikey=FAKEKEYBBB")
	var out bytes.Buffer
	lines := []string{
		(&url.Error{Op: "Post", URL: "https://node-b.example/rpc?apikey=FAKEKEYBBB", Err: errors.New("dial tcp: lookup node-b.example: no such host")}).Error(),
		(&url.Error{Op: "Post", URL: "https://node-a.example/v2/FAKEKEYAAA", Err: errors.New("EOF")}).Error(),
	}
	for _, l := range lines {
		if _, err := redact.EnvWriter(&out).Write([]byte(l + "\n")); err != nil {
			t.Fatal(err)
		}
	}
	got := strings.ToLower(out.String())
	for _, s := range []string{"node-a.example", "node-b.example", "fakekeyaaa", "fakekeybbb"} {
		if strings.Contains(got, s) {
			t.Errorf("output keeps %q: %s", s, out.String())
		}
	}
}
