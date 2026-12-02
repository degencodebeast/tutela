package server

import (
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestAccessLogRecordsMethodPathAndStatusOnly(t *testing.T) {
	var lines []string
	logf := func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
	h := AccessLog(logf, http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/denied" {
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		_, _ = w.Write([]byte("ok"))
	}))

	req := httptest.NewRequest("GET", "/api/loan/0xabc?x=secretquery", nil)
	req.Header.Set("x-tutela-secret", "SECRETVALUE")
	h.ServeHTTP(httptest.NewRecorder(), req)
	h.ServeHTTP(httptest.NewRecorder(), httptest.NewRequest("GET", "/denied", nil))

	want := []string{"api GET /api/loan/0xabc 200", "api GET /denied 401"}
	if len(lines) != 2 || lines[0] != want[0] || lines[1] != want[1] {
		t.Fatalf("log lines = %q, want %q", lines, want)
	}
	for _, l := range lines {
		if strings.Contains(l, "SECRETVALUE") || strings.Contains(l, "secretquery") {
			t.Errorf("log line carries a header value or a query: %q", l)
		}
	}
}
