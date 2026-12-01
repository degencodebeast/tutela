package server

import (
	"crypto/subtle"
	"errors"
	"net/http"
)

// RequireSecret wraps every route: a request without the shared secret header, or with a wrong value, gets 401 and no data.
// It reads no country header; the US gate lives in the page's server.
func RequireSecret(headerName, secret string, next http.Handler) (http.Handler, error) {
	if headerName == "" || secret == "" {
		return nil, errors.New("shared secret header name and value must both be set")
	}
	want := []byte(secret)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if subtle.ConstantTimeCompare([]byte(r.Header.Get(headerName)), want) != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	}), nil
}
