package rpcerr

import (
	"context"
	"errors"
	"fmt"
	"net/url"
	"strings"
	"testing"
)

// A transport error from a cancelled or timed-out call names that kind, so a log shows why the read ended.
// The URL in the wrapped error never reaches the result.
func TestSafe_transportErrorNamesCancelAndTimeout(t *testing.T) {
	const secret = "https://rpc.example/key-1234"
	cases := []struct {
		name  string
		cause error
		want  string
	}{
		{"cancelled", context.Canceled, "rpc transport error: Post (request canceled)"},
		{"timed out", context.DeadlineExceeded, "rpc transport error: Post (deadline exceeded)"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			got := Safe(&url.Error{Op: "Post", URL: secret, Err: c.cause})
			if got.Error() != c.want {
				t.Fatalf("got %q, want %q", got.Error(), c.want)
			}
			if strings.Contains(got.Error(), "key-1234") {
				t.Fatal("result holds the URL")
			}
		})
	}
}

// The result never holds a part of the URL or its path, in the cancelled, the deadline and the plain case.
func TestSafe_transportErrorNeverHoldsUrlParts(t *testing.T) {
	const full = "https://rpc.example.invalid/v2/abcd1234secret"
	for name, cause := range map[string]error{
		"cancelled": context.Canceled,
		"deadline":  context.DeadlineExceeded,
		"plain":     errors.New("dial tcp rpc.example.invalid:443: connection refused"),
	} {
		t.Run(name, func(t *testing.T) {
			// The URL sits in the url.Error and the inner error's own text holds it too.
			inner := fmt.Errorf("dial tcp: lookup %s: %w", full, cause)
			got := Safe(fmt.Errorf("read: %w", &url.Error{Op: "Post", URL: full, Err: inner})).Error()
			for _, part := range []string{"example", "invalid", "rpc.", "lookup", "abcd1234", "secret", "v2", "https", "dial", "refused", "443"} {
				if strings.Contains(got, part) {
					t.Fatalf("%q holds %q", got, part)
				}
			}
		})
	}
}
