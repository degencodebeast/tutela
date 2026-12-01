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
