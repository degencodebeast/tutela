package server_test

import (
	"bytes"
	"io/fs"
	"log"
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

func TestRequireBearer(t *testing.T) {
	h, err := server.RequireBearer("s3cret", "", okHandler())
	if err != nil {
		t.Fatal(err)
	}
	cases := []struct {
		name   string
		header map[string]string
		want   int
	}{
		{"right token", map[string]string{"Authorization": "Bearer s3cret"}, http.StatusOK},
		{"no header", nil, http.StatusUnauthorized},
		{"wrong token", map[string]string{"Authorization": "Bearer nope"}, http.StatusUnauthorized},
		{"empty token", map[string]string{"Authorization": "Bearer "}, http.StatusUnauthorized},
		{"prefix of token", map[string]string{"Authorization": "Bearer s3cre"}, http.StatusUnauthorized},
		{"token with a suffix", map[string]string{"Authorization": "Bearer s3crets"}, http.StatusUnauthorized},
		{"token without the scheme", map[string]string{"Authorization": "s3cret"}, http.StatusUnauthorized},
		{"another scheme", map[string]string{"Authorization": "Basic s3cret"}, http.StatusUnauthorized},
		{"token in another header", map[string]string{"X-Other": "Bearer s3cret"}, http.StatusUnauthorized},
		{"old custom header", map[string]string{"X-Tutela-Secret": "s3cret"}, http.StatusUnauthorized},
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

func TestRequireBearerAcceptsThePreviousTokenForRotation(t *testing.T) {
	h, err := server.RequireBearer("new-token", "old-token", okHandler())
	if err != nil {
		t.Fatal(err)
	}
	for token, want := range map[string]int{"new-token": http.StatusOK, "old-token": http.StatusOK, "older-token": http.StatusUnauthorized} {
		req := httptest.NewRequest("GET", "/api/loan/0x0", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != want {
			t.Fatalf("token %q gave %d, want %d", token, rec.Code, want)
		}
	}
}

func TestRequireBearerWithNoPreviousTokenRefusesAnEmptyBearer(t *testing.T) {
	h, _ := server.RequireBearer("new-token", "", okHandler())
	req := httptest.NewRequest("GET", "/api/loan/0x0", nil)
	req.Header.Set("Authorization", "Bearer ")
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("an empty bearer matched the unset previous token: %d", rec.Code)
	}
}

func TestRequireBearerLogsNoTokenOnRefusal(t *testing.T) {
	var logged bytes.Buffer
	log.SetOutput(&logged)
	defer log.SetOutput(os.Stderr)
	h, _ := server.RequireBearer("s3cret-live", "s3cret-old", okHandler())
	for _, token := range []string{"wrong-guess-1", "s3cret-liv"} {
		req := httptest.NewRequest("GET", "/api/loan/0x0", nil)
		req.Header.Set("Authorization", "Bearer "+token)
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, req)
		if rec.Code != http.StatusUnauthorized || strings.Contains(rec.Body.String(), token) {
			t.Fatalf("refusal %d body %q", rec.Code, rec.Body.String())
		}
	}
	for _, leak := range []string{"wrong-guess-1", "s3cret-live", "s3cret-old", "s3cret-liv"} {
		if strings.Contains(logged.String(), leak) {
			t.Fatalf("log holds %q", leak)
		}
	}
}

func TestRequireBearerRefusesAnEmptyToken(t *testing.T) {
	if _, err := server.RequireBearer("", "", okHandler()); err == nil {
		t.Fatal("empty token accepted")
	}
	if _, err := server.RequireBearer("", "old", okHandler()); err == nil {
		t.Fatal("empty token accepted when a previous token is set")
	}
}

func TestSecretCheckCoversEveryRoute(t *testing.T) {
	h, _ := server.RequireBearer("s3cret", "", okHandler())
	for _, path := range []string{"/", "/api/loan/x", "/anything"} {
		rec := httptest.NewRecorder()
		h.ServeHTTP(rec, httptest.NewRequest("POST", path, nil))
		if rec.Code != http.StatusUnauthorized {
			t.Fatalf("%s gave %d", path, rec.Code)
		}
	}
}

func TestServerReadsNoCountryHeader(t *testing.T) {
	h, _ := server.RequireBearer("s3cret", "", okHandler())
	for _, country := range []string{"US", "DE", ""} {
		req := httptest.NewRequest("GET", "/api/loan/x", nil)
		req.Header.Set("Authorization", "Bearer s3cret")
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
