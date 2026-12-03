package rpcerr

import (
	"context"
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
