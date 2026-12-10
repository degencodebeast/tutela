package main

import (
	"strings"
	"testing"
	"time"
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

// An unset TUTELA_LOG_RPC_URL means no log node: the main node answers log queries.
func TestDialLogNode_unsetIsNoNode(t *testing.T) {
	t.Setenv("TUTELA_LOG_RPC_URL", "")
	node, err := dialLogNode(t.Context())
	if node != nil || err != nil {
		t.Fatalf("got %v, %v; want none", node, err)
	}
}

// A bad address fails with no part of it in the error.
func TestDialLogNode_errorHasNoAddress(t *testing.T) {
	t.Setenv("TUTELA_LOG_RPC_URL", "ht!tp://secret-logs.example/KEY77")
	_, err := dialLogNode(t.Context())
	if err == nil {
		t.Fatal("want an error for a bad address")
	}
	if msg := err.Error(); len(msg) == 0 || strings.Contains(msg, "secret-logs") || strings.Contains(msg, "KEY77") {
		t.Fatalf("error %q holds the address", msg)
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
