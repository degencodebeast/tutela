package server_test

import (
	"net/http"
	"net/http/httptest"
	"testing"

	"tutela/backend/internal/server"
)

// The page takes its call limit from the mode the server reports, so the server's own mode is the only truth.
func TestWithModeHeader_namesTheServersModeOnEveryAnswer(t *testing.T) {
	for _, mode := range []string{"fork", "mainnet"} {
		next := http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { w.WriteHeader(http.StatusServiceUnavailable) })
		rec := httptest.NewRecorder()
		server.WithModeHeader(mode, next).ServeHTTP(rec, httptest.NewRequest(http.MethodGet, "/api/gap", nil))
		if got := rec.Header().Get("X-Tutela-Mode"); got != mode {
			t.Fatalf("mode %q: header is %q", mode, got)
		}
		if rec.Code != http.StatusServiceUnavailable {
			t.Fatalf("the wrapped answer changed: %d", rec.Code)
		}
	}
}
