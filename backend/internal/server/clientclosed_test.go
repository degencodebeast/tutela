package server_test

import (
	"context"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"

	"tutela/backend/internal/server"
)

// A read that fails because the caller cancelled its own request is not a server fault: it answers 499, and only then.
// A server deadline and a real chain failure stay 502.
func TestChainReadFailure_statusFollowsWhoEndedTheRequest(t *testing.T) {
	const path = "/api/after/0x000000000000000000000000000000000000dEaD?action=repay&reserve=7&amount=5"
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	expired, cancelExpired := context.WithDeadline(context.Background(), time.Now().Add(-time.Second))
	defer cancelExpired()
	cases := []struct {
		name string
		ctx  context.Context
		want int
	}{
		{"the client cancelled the request", cancelled, 499},
		{"the server deadline passed", expired, http.StatusBadGateway},
		{"the chain read failed on a live request", context.Background(), http.StatusBadGateway},
	}
	for _, c := range cases {
		req := httptest.NewRequest(http.MethodGet, path, nil).WithContext(c.ctx)
		rec := httptest.NewRecorder()
		server.New(deployedCfg(), guardReader{err: errors.New("spoke read: rpc transport error")}).ServeHTTP(rec, req)
		if rec.Code != c.want {
			t.Errorf("%s: status %d, want %d", c.name, rec.Code, c.want)
		}
	}
}
