package server

import "net/http"

// WithModeHeader adds X-Tutela-Mode (fork or mainnet) to every answer. The page reads it to choose its call limit:
// a fork answers a cold read slowly and gets a longer limit, mainnet keeps the short one.
func WithModeHeader(mode string, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("X-Tutela-Mode", mode)
		next.ServeHTTP(w, r)
	})
}
