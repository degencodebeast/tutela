package server_test

import (
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tutela/backend/internal/server"
)

func okHandler() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"data":"secret data"}`))
	})
}

func TestRequireSecret(t *testing.T) {
	h, err := server.RequireSecret("X-Tutela-Secret", "s3cret", okHandler())
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		header map[string]string
		want   int
	}{
		{"right value", map[string]string{"X-Tutela-Secret": "s3cret"}, http.StatusOK},
		{"no header", nil, http.StatusUnauthorized},
		{"wrong value", map[string]string{"X-Tutela-Secret": "nope"}, http.StatusUnauthorized},
		{"empty value", map[string]string{"X-Tutela-Secret": ""}, http.StatusUnauthorized},
		{"prefix of value", map[string]string{"X-Tutela-Secret": "s3cre"}, http.StatusUnauthorized},
		{"value in another header", map[string]string{"X-Other": "s3cret"}, http.StatusUnauthorized},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest("GET", "/api/loan/0x0", nil)
			for k, v := range c.header {
				req.Header.Set(k, v)
			}
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != c.want {
				t.Fatalf("status %d, want %d", rec.Code, c.want)
			}
			if c.want == http.StatusUnauthorized && strings.Contains(rec.Body.String(), "data") {
				t.Fatalf("401 body carries data: %s", rec.Body.String())
			}
		})
	}
}

func TestRequireSecretRefusesEmptyConfig(t *testing.T) {
	if _, err := server.RequireSecret("", "x", okHandler()); err == nil {
		t.Fatal("empty header name accepted")
	}
	if _, err := server.RequireSecret("X-Tutela-Secret", "", okHandler()); err == nil {
		t.Fatal("empty secret value accepted")
	}
}

func TestSecretCheckCoversEveryRoute(t *testing.T) {
	h, _ := server.RequireSecret("X-Tutela-Secret", "s3cret", okHandler())
	for _, path := range []string{"/", "/api/loan/x", "/anything"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("POST", path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s gave %d", path, rec.Code)
		}
	}
}

func TestServerReadsNoCountryHeader(t *testing.T) {
	h, _ := server.RequireSecret("X-Tutela-Secret", "s3cret", okHandler())
	for _, country := range []string{"US", "DE", ""} {
		req := httptest.NewRequest("GET", "/api/loan/x", nil)
		req.Header.Set("X-Tutela-Secret", "s3cret")
		if country != "" {
			req.Header.Set("x-vercel-ip-country", country)
		}
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusOK {
			t.Fatalf("country %q changed the answer to %d", country, rec.Code)
		}
	}
}

func TestNoGoSourceReadsACountryHeader(t *testing.T) {
	err := filepath.WalkDir("../..", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d.IsDir() || !strings.HasSuffix(path, ".go") || strings.HasSuffix(path, "_test.go") {
			return err
		}
		src, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if s := strings.ToLower(string(src)); strings.Contains(s, "ip-country") || strings.Contains(s, "ipcountry") {
			t.Errorf("%s reads a country header", path)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
}
