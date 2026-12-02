package server

import (
	"crypto/sha256"
	"crypto/subtle"
	"errors"
	"net/http"
	"strings"
)

// RequireBearer wraps every route: a request without "Authorization: Bearer <token>", or with a token that is
// neither the current nor the previous one, gets 401 and no data. The previous token (may be empty) lets the
// token rotate with no downtime. The check is constant time, and no token is ever logged or echoed.
// It reads no country header; the US gate lives in the page's server.
func RequireBearer(token, previous string, next http.Handler) (http.Handler, error) {
	if token == "" {
		return nil, errors.New("the API token must be set")
	}
	want := sha256.Sum256([]byte(token))
	var wantPrev [sha256.Size]byte
	hasPrev := previous != ""
	if hasPrev {
		wantPrev = sha256.Sum256([]byte(previous))
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		got, ok := strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
		sum := sha256.Sum256([]byte(got))
		// Hashing first gives both sides one length; both comparisons always run.
		matchCurrent := subtle.ConstantTimeCompare(sum[:], want[:])
		matchPrevious := 0
		if hasPrev {
			matchPrevious = subtle.ConstantTimeCompare(sum[:], wantPrev[:])
		}
		if !ok || got == "" || matchCurrent|matchPrevious != 1 {
			writeJSON(w, http.StatusUnauthorized, map[string]string{"error": "unauthorized"})
			return
		}
		next.ServeHTTP(w, r)
	}), nil
}
