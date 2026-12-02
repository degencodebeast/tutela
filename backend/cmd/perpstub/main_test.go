package main

import (
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestListen_refusesAPortInUse(t *testing.T) {
	first, err := listen(8799)
	if err != nil {
		t.Skipf("port 8799 is not free on this machine: %v", err)
	}
	defer first.Close()
	second, err := listen(8799)
	if err == nil {
		second.Close()
		t.Fatal("a second listener on a busy port must be refused")
	}
	if !strings.Contains(err.Error(), "already in use") {
		t.Errorf("message = %q, want it to say the port is in use", err)
	}
}

func TestListen_bindsLoopbackOnly(t *testing.T) {
	ln, err := listen(8798)
	if err != nil {
		t.Skipf("port 8798 is not free on this machine: %v", err)
	}
	defer ln.Close()
	if got := ln.Addr().String(); got != "127.0.0.1:8798" {
		t.Errorf("address = %s, want 127.0.0.1:8798", got)
	}
}

func TestListen_refusesPortsOutsideTheRange(t *testing.T) {
	for _, p := range []int{0, 80, 8545, 8618, 8699, 8800, 65535} {
		if ln, err := listen(p); err == nil {
			ln.Close()
			t.Errorf("port %d accepted", p)
		}
	}
}

func TestHandler_servesTheRecordedAnswerOnlyForTheExactRequest(t *testing.T) {
	srv := httptest.NewServer(handler([]byte(`[{"universe":[]},[]]`)))
	defer srv.Close()
	res, err := http.Post(srv.URL+"/info", "application/json", strings.NewReader(wantBody))
	if err != nil {
		t.Fatal(err)
	}
	body, _ := io.ReadAll(res.Body)
	if res.StatusCode != 200 || string(body) != `[{"universe":[]},[]]` {
		t.Errorf("status %d body %s", res.StatusCode, body)
	}
	bad, _ := http.Post(srv.URL+"/info", "application/json", strings.NewReader(`{"type":"allMids"}`))
	if bad.StatusCode != http.StatusBadRequest {
		t.Errorf("a different request got %d", bad.StatusCode)
	}
	get, _ := http.Get(srv.URL + "/info")
	if get.StatusCode == 200 {
		t.Error("GET must not be served")
	}
}
