package server

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"time"
)

// WithLivez answers GET /livez with exactly "ok" and no secret, and passes every other request on. It
// carries no data, mode or chain information: a container health probe has no secret to send.
func WithLivez(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodGet && r.URL.Path == "/livez" {
			w.Header().Set("Content-Type", "text/plain; charset=utf-8")
			_, _ = io.WriteString(w, "ok")
			return
		}
		next.ServeHTTP(w, r)
	})
}

// Healthcheck calls /livez on the listen address and returns nil only for status 200 and the body "ok".
// A wildcard listen host (0.0.0.0, [::] or none) is called on loopback. An image with no curl runs this
// through the binary's -healthcheck flag.
func Healthcheck(ctx context.Context, listenAddr string) error {
	host, port, err := net.SplitHostPort(listenAddr)
	if err != nil {
		return fmt.Errorf("listen address %q: %w", listenAddr, err)
	}
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		host = "127.0.0.1"
	}
	ctx, cancel := context.WithTimeout(ctx, 3*time.Second)
	defer cancel()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, "http://"+net.JoinHostPort(host, port)+"/livez", nil)
	if err != nil {
		return err
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		return errors.New("livez not reachable")
	}
	defer res.Body.Close()
	body, err := io.ReadAll(io.LimitReader(res.Body, 16))
	if err != nil || res.StatusCode != http.StatusOK || string(body) != "ok" {
		return fmt.Errorf("livez answered status %d", res.StatusCode)
	}
	return nil
}

// RequireReady answers 503 "Not ready" on every route it wraps while ready() is false, so a stalled chain never
// shows stale data as live. /livez sits outside it and stays process-only.
func RequireReady(ready func() bool, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if !ready() {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Not ready"})
			return
		}
		next.ServeHTTP(w, r)
	})
}
