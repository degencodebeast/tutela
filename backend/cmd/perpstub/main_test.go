package main

import (
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

// The busy-port proof uses a port only this test owns: the OS picks it, the test holds it, and the refusal is checked on it.
func TestBind_refusesAPortInUse(t *testing.T) {
	held, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer held.Close()
	second, err := bind(held.Addr().String())
	if err == nil {
		second.Close()
		t.Fatal("a second listener on a busy port must be refused")
	}
	if !strings.Contains(err.Error(), "already in use") || !strings.Contains(err.Error(), held.Addr().String()) {
		t.Errorf("message = %q, want it to name the address and say it is in use", err)
	}
}

func TestBind_bindsTheLoopbackAddressItIsGiven(t *testing.T) {
	ln, err := bind("127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer ln.Close()
	host, _, _ := net.SplitHostPort(ln.Addr().String())
	if host != "127.0.0.1" {
		t.Errorf("host = %s, want 127.0.0.1", host)
	}
}

func TestWithout_dropsTheNamedStocksFromBothHalves(t *testing.T) {
	body := []byte(`[{"universe":[{"name":"xyz:NVDA"},{"name":"xyz:TSLA"},{"name":"xyz:AAPL"}]},[{"markPx":"1"},{"markPx":"2"},{"markPx":"3"}]]`)
	got, err := without(body, "NVDA, AAPL")
	if err != nil {
		t.Fatal(err)
	}
	want := `[{"universe":[{"name":"xyz:TSLA"}]},[{"markPx":"2"}]]`
	if string(got) != want {
		t.Errorf("got %s, want %s", got, want)
	}
	if same, _ := without(body, ""); string(same) != string(body) {
		t.Error("no omit must leave the answer as it is")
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
