package keeper

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"
)

// The stub server is local: no test calls an outside host.
func TestWebhookAlerter_postsJSON_andItsErrorsNeverHoldTheURL(t *testing.T) {
	var mu sync.Mutex
	var got map[string]string
	var ctype, method string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		defer mu.Unlock()
		method, ctype = r.Method, r.Header.Get("Content-Type")
		_ = json.Unmarshal(b, &got)
	}))
	url := srv.URL + "/hook/SECRETTOKEN77"
	a := NewWebhookAlerter(url, time.Second)
	borrower := common.HexToAddress("0x00000000000000000000000000000000000b0b09")
	if err := a.Alert(context.Background(), Alert{Kind: AlertProtectStuck, Text: "stuck: because", Borrower: borrower}); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if method != "POST" || ctype != "application/json" || got["kind"] != AlertProtectStuck || got["text"] != "stuck: because" || common.HexToAddress(got["borrower"]) != borrower {
		t.Errorf("method %s type %s body %v", method, ctype, got)
	}
	mu.Unlock()
	srv.Close()
	err := a.Alert(context.Background(), Alert{Kind: AlertRPCDown, Text: "x"})
	if err == nil || strings.Contains(err.Error(), "SECRETTOKEN77") || strings.Contains(err.Error(), "127.0.0.1") {
		t.Fatalf("error %v: must exist and hold no part of the URL", err)
	}
}

func TestWebhookAlerter_aNon2xxAnswer_isAnError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { w.WriteHeader(500) }))
	defer srv.Close()
	if err := NewWebhookAlerter(srv.URL, time.Second).Alert(context.Background(), Alert{Kind: AlertLowGas}); err == nil {
		t.Error("a 500 answer was taken as delivered")
	}
}

func TestHTTPHeartbeat_getsTheURL_andItsErrorsNeverHoldIt(t *testing.T) {
	var mu sync.Mutex
	var method, path string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		method, path = r.Method, r.URL.Path
		mu.Unlock()
	}))
	hb := NewHTTPHeartbeat(srv.URL+"/ping/TOKEN55", time.Second)
	if err := hb.Beat(context.Background()); err != nil {
		t.Fatal(err)
	}
	mu.Lock()
	if method != "GET" || path != "/ping/TOKEN55" {
		t.Errorf("%s %s", method, path)
	}
	mu.Unlock()
	srv.Close()
	if err := hb.Beat(context.Background()); err == nil || strings.Contains(err.Error(), "TOKEN55") {
		t.Fatalf("error %v", err)
	}
}
