package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync/atomic"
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
	_, err := dialLogNode(t.Context(), "ht!tp://secret-logs.example/KEY77", nil)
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

// The chain check is lazy: a failed check (a 429 at start) only fails that call and is tried again; only a wrong chain id disables the
// node for good.
func TestCheckedNode_retriesAFailedCheck_andRefusesAWrongChainForGood(t *testing.T) {
	var logID atomic.Value
	var fail atomic.Bool
	logID.Store("0x2105")
	logSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		if req.Method == "eth_chainId" && fail.Load() {
			http.Error(w, "slow down", http.StatusTooManyRequests)
			return
		}
		result := `"0x64"`
		if req.Method == "eth_chainId" {
			result = `"` + logID.Load().(string) + `"`
		}
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + result + `}`))
	}))
	t.Cleanup(logSrv.Close)
	logClient, err := ethclient.Dial(logSrv.URL)
	if err != nil {
		t.Fatal(err)
	}
	node := newCheckedNode(logClient, chainStub(t, "0x2105"))
	fail.Store(true)
	if _, err := node.BlockNumber(t.Context()); err == nil {
		t.Fatal("a failed check must fail the call")
	}
	fail.Store(false)
	if n, err := node.BlockNumber(t.Context()); err != nil || n != 100 {
		t.Fatalf("after the node recovered: %d, %v", n, err)
	}
	node = newCheckedNode(logClient, chainStub(t, "0x1"))
	for k := 0; k < 2; k++ {
		if _, err := node.BlockNumber(t.Context()); err == nil {
			t.Fatal("a wrong chain was accepted")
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
