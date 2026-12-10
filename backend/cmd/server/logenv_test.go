package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/ethclient"
)

// TUTELA_LOG_RANGE: unset gives the default (0 here means "the default"), a whole number above 0 is used, anything else is refused.
func TestLogRange(t *testing.T) {
	for _, tc := range []struct {
		in      string
		want    uint64
		wantErr bool
	}{
		{"", 0, false}, {"5000", 5000, false}, {"1", 1, false},
		{"0", 0, true}, {"-5", 0, true}, {"abc", 0, true}, {"10.5", 0, true}, {" 10 ", 0, true}, {"99999999999999999999999", 0, true},
	} {
		t.Setenv("TUTELA_LOG_RANGE", tc.in)
		got, err := logRange()
		if (err != nil) != tc.wantErr || got != tc.want {
			t.Errorf("%q: got %d, %v; want %d, error %v", tc.in, got, err, tc.want, tc.wantErr)
		}
	}
}

// A bad address fails with no part of it in the error.
func TestDialLogNode_errorHasNoAddress(t *testing.T) {
	_, err := dialLogNode(t.Context(), "ht!tp://secret-logs.example/KEY77")
	if err == nil {
		t.Fatal("want an error for a bad address")
	}
	if msg := err.Error(); strings.Contains(msg, "secret-logs") || strings.Contains(msg, "KEY77") {
		t.Fatalf("error %q holds the address", msg)
	}
}

func chainStub(t *testing.T, id string) *ethclient.Client {
	t.Helper()
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID json.RawMessage `json:"id"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":"` + id + `"}`))
	}))
	t.Cleanup(srv.Close)
	c, err := ethclient.Dial(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestRequireSameChain(t *testing.T) {
	main := chainStub(t, "0x2105")
	if err := requireSameChain(t.Context(), chainStub(t, "0x2105"), main); err != nil {
		t.Fatalf("same chain refused: %v", err)
	}
	if err := requireSameChain(t.Context(), chainStub(t, "0x1"), main); err == nil {
		t.Fatal("a log node on another chain was accepted")
	}
}

func TestLogURLs(t *testing.T) {
	for _, tc := range []struct {
		in      string
		want    []string
		wantErr bool
	}{
		{"", nil, false},
		{"https://a.example/k1", []string{"https://a.example/k1"}, false},
		{" https://a.example/k1 , https://b.example/k2 ", []string{"https://a.example/k1", "https://b.example/k2"}, false},
		{"https://a.example/k1,,https://b.example/k2", nil, true},
		{"https://a.example/k1,", nil, true},
		{" ", nil, true},
	} {
		t.Setenv("TUTELA_LOG_RPC_URL", tc.in)
		got, err := logURLs()
		if (err != nil) != tc.wantErr || strings.Join(got, "|") != strings.Join(tc.want, "|") {
			t.Errorf("%q: got %v, %v; want %v, error %v", tc.in, got, err, tc.want, tc.wantErr)
		}
		if err != nil && (strings.Contains(err.Error(), "a.example") || strings.Contains(err.Error(), "k1")) {
			t.Errorf("%q: error holds the value: %v", tc.in, err)
		}
	}
}

func TestLogPoll(t *testing.T) {
	for _, tc := range []struct {
		in      string
		want    time.Duration
		wantErr bool
	}{
		{"", 0, false}, {"2s", 2 * time.Second, false}, {"250ms", 250 * time.Millisecond, false}, {"1m", time.Minute, false},
		{"100ms", 0, true}, {"2m", 0, true}, {"2", 0, true}, {"abc", 0, true}, {"-1s", 0, true},
	} {
		t.Setenv("TUTELA_LOG_POLL", tc.in)
		got, err := logPoll()
		if (err != nil) != tc.wantErr || got != tc.want {
			t.Errorf("%q: got %v, %v; want %v, error %v", tc.in, got, err, tc.want, tc.wantErr)
		}
	}
}
