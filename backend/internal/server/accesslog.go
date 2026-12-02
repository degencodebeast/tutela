package server

import (
	"net/http"
	"strings"
)

// AccessLog writes one line per request: method, route pattern and status, for example "api GET /api/loan/:address 200".
// It logs the route pattern, never the raw path, so no address a person checks is recorded; it never writes a header
// value or a query string. With a nil logf it is off and returns next unchanged: production does not set the flag that
// turns it on (cmd/server/main.go). It wraps the whole handler, so a refused request is logged too.
func AccessLog(logf func(format string, args ...any), next http.Handler) http.Handler {
	if logf == nil {
		return next
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		rec := &statusRecorder{ResponseWriter: w, status: http.StatusOK}
		next.ServeHTTP(rec, r)
		logf("api %s %s %d", r.Method, routePattern(r), rec.status)
	})
}

// routePattern is the matched mux pattern without its method, with the address wildcard shown as :address. A request the
// mux never saw (refused before it) is named by its prefix; anything else is "(unmatched)".
func routePattern(r *http.Request) string {
	pattern := r.Pattern
	if pattern == "" && strings.HasPrefix(r.URL.Path, "/api/loan/") {
		pattern = "/api/loan/{address}"
	}
	if _, path, ok := strings.Cut(pattern, " "); ok {
		pattern = path
	}
	if pattern == "" {
		return "(unmatched)"
	}
	return strings.ReplaceAll(pattern, "{address}", ":address")
}

type statusRecorder struct {
	http.ResponseWriter
	status int
}

func (s *statusRecorder) WriteHeader(code int) {
	s.status = code
	s.ResponseWriter.WriteHeader(code)
}
