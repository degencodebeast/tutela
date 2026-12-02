package server_test

import (
	"context"
	"net"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"tutela/backend/internal/server"
)

func securedWithLivez(t *testing.T) http.Handler {
	t.Helper()
	secured, err := server.RequireSecret("X-Tutela-Secret", "s3cret", server.New(mainnetNoGuard(), fakeReader{}))
	if err != nil {
		t.Fatal(err)
	}
	return server.WithLivez(secured)
}

func TestLivez_needsNoSecretAndAnswersExactlyOk(t *testing.T) {
	code, body := get(t, securedWithLivez(t), "/livez")
	if code != http.StatusOK || body != "ok" {
		t.Fatalf("status %d body %q, want 200 and exactly ok", code, body)
	}
}

func TestLivez_everyOtherRouteStillNeedsTheSecret(t *testing.T) {
	h := securedWithLivez(t)
	for _, p := range []string{"/api/health/0x00000000000000000000000000000000000000a1", "/api/loan/0x00000000000000000000000000000000000000a1", "/livez/x", "/livez/", "/", "/LIVEZ"} {
		if code, _ := get(t, h, p); code != http.StatusUnauthorized {
			t.Errorf("%s: status %d, want 401", p, code)
		}
	}
	w := httptest.NewRecorder()
	h.ServeHTTP(w, httptest.NewRequest(http.MethodPost, "/livez", nil))
	if w.Code != http.StatusUnauthorized {
		t.Errorf("POST /livez: status %d, want 401", w.Code)
	}
}

func TestHealthcheck_liveServerReturnsNil_noServerReturnsError(t *testing.T) {
	srv := httptest.NewServer(securedWithLivez(t))
	if err := server.Healthcheck(context.Background(), strings.TrimPrefix(srv.URL, "http://")); err != nil {
		t.Fatalf("live server: %v", err)
	}
	addr := strings.TrimPrefix(srv.URL, "http://")
	srv.Close()
	if err := server.Healthcheck(context.Background(), addr); err == nil {
		t.Fatal("no server must give an error")
	}
}

func TestHealthcheck_wildcardListenAddressIsCalledOnLoopback(t *testing.T) {
	srv := httptest.NewServer(securedWithLivez(t))
	defer srv.Close()
	port := srv.URL[strings.LastIndex(srv.URL, ":")+1:]
	if err := server.Healthcheck(context.Background(), "0.0.0.0:"+port); err != nil {
		t.Fatalf("0.0.0.0 address: %v", err)
	}
}

func TestHealthcheck_wrongBodyIsAFailure(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) { _, _ = w.Write([]byte("ok\n")) }))
	defer srv.Close()
	if err := server.Healthcheck(context.Background(), strings.TrimPrefix(srv.URL, "http://")); err == nil {
		t.Fatal("a body other than exactly ok must fail")
	}
}

// The binary's own exit code: 0 on a live server, 1 on none. The flag runs before any other start step,
// so it needs no RPC address, secret or config.
func TestServerBinary_healthcheckFlagExitCodes(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "server")
	build := exec.Command("go", "build", "-o", bin, "tutela/backend/cmd/server")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	srv := httptest.NewServer(securedWithLivez(t))
	run := func(addr string) int {
		cmd := exec.Command(bin, "-healthcheck")
		cmd.Env = append(envWithout("TUTELA_CONFIG"), "TUTELA_SERVER_ADDR="+addr, "TUTELA_SERVER_RPC_URL=")
		err := cmd.Run()
		if err == nil {
			return 0
		}
		if ee, ok := err.(*exec.ExitError); ok {
			return ee.ExitCode()
		}
		t.Fatal(err)
		return -1
	}
	live := strings.TrimPrefix(srv.URL, "http://")
	if code := run(live); code != 0 {
		t.Fatalf("live server: exit %d, want 0", code)
	}
	srv.Close()
	if code := run(live); code != 1 {
		t.Fatalf("no server: exit %d, want 1", code)
	}
}

// Start failures name the cause in plain words, and never print the RPC address.
func TestServerBinary_startFailuresAreClear(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "server")
	if out, err := exec.Command("go", "build", "-o", bin, "tutela/backend/cmd/server").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	const rpcURL = "http://127.0.0.1:1/SECRETKEY55"
	repo, _ := filepath.Abs(filepath.Join("..", "..", ".."))
	cases := []struct {
		name string
		env  []string
		want string
	}{
		{"no rpc url", []string{"TUTELA_SERVER_RPC_URL="}, "TUTELA_SERVER_RPC_URL is not set"},
		{"config path outside the list", []string{"TUTELA_SERVER_RPC_URL=" + rpcURL, "TUTELA_CONFIG=config/other.json"}, "TUTELA_CONFIG must be one of"},
		{"config var set but empty", []string{"TUTELA_SERVER_RPC_URL=" + rpcURL, "TUTELA_CONFIG="}, "TUTELA_CONFIG is set but empty; unset it to use config/tutela.json"},
		{"rpc not reachable", []string{"TUTELA_SERVER_RPC_URL=" + rpcURL, "TUTELA_CONFIG=config/tutela.mainnet.json"}, "start failed, rpc node"},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			cmd := exec.Command(bin)
			cmd.Env = append(envWithout("TUTELA_CONFIG"), append([]string{"TUTELA_ROOT=" + repo}, c.env...)...)
			out, err := cmd.CombinedOutput()
			if err == nil {
				t.Fatal("the server started")
			}
			if !strings.Contains(string(out), c.want) {
				t.Fatalf("output %q does not contain %q", out, c.want)
			}
			if strings.Contains(string(out), "SECRETKEY55") {
				t.Fatalf("output carries the RPC address: %q", out)
			}
		})
	}
}

func TestRequireReady_notReady_answers503ForApiAndKeepsLivezOk(t *testing.T) {
	ready := false
	inner, err := server.RequireSecret("X-Tutela-Secret", "s3cret", server.RequireReady(func() bool { return ready }, server.New(mainnetNoGuard(), fakeReader{})))
	if err != nil {
		t.Fatal(err)
	}
	h := server.WithLivez(inner)
	api := func() int {
		w := httptest.NewRecorder()
		req := httptest.NewRequest(http.MethodGet, "/api/health/0x00000000000000000000000000000000000000a1", nil)
		req.Header.Set("X-Tutela-Secret", "s3cret")
		h.ServeHTTP(w, req)
		return w.Code
	}
	if code := api(); code != http.StatusServiceUnavailable {
		t.Fatalf("not ready: status %d, want 503", code)
	}
	if code, body := get(t, h, "/livez"); code != http.StatusOK || body != "ok" {
		t.Fatalf("livez while not ready: %d %q", code, body)
	}
	ready = true
	if code := api(); code != http.StatusOK {
		t.Fatalf("ready: status %d, want 200", code)
	}
}

// envWithout returns the process environment minus one name.
func envWithout(name string) []string {
	var out []string
	for _, kv := range os.Environ() {
		if !strings.HasPrefix(kv, name+"=") {
			out = append(out, kv)
		}
	}
	return out
}

// A provider that accepts the connection and never answers must end in a refusal that names the check, within the
// limit, on the real start path. TUTELA_START_CHECK_TIMEOUT only shortens the limit for this test.
func TestServerBinary_silentProvider_refusesWithinTheLimit(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "server")
	if out, err := exec.Command("go", "build", "-o", bin, "tutela/backend/cmd/server").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			defer conn.Close() // held open, never answered
		}
	}()
	repo, _ := filepath.Abs(filepath.Join("..", "..", ".."))
	cmd := exec.Command(bin)
	cmd.Env = append(envWithout("TUTELA_CONFIG"), "TUTELA_ROOT="+repo, "TUTELA_CONFIG=config/tutela.mainnet.json",
		"TUTELA_SERVER_RPC_URL=http://"+l.Addr().String()+"/KEY66", "TUTELA_START_CHECK_TIMEOUT=1500ms")
	start := time.Now()
	done := make(chan []byte, 1)
	go func() { out, _ := cmd.CombinedOutput(); done <- out }()
	select {
	case out := <-done:
		if !strings.Contains(string(out), "start failed, rpc node") || strings.Contains(string(out), "KEY66") {
			t.Fatalf("output %q", out)
		}
		if took := time.Since(start); took > 8*time.Second {
			t.Fatalf("took %s", took)
		}
	case <-time.After(15 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("the server did not refuse: a silent provider hangs the start")
	}
}

// The hook may only shorten the 30 s limit: 10m still refuses at about 30 s, not later.
func TestServerBinary_startCheckTimeoutHookCannotWidenTheLimit(t *testing.T) {
	if testing.Short() {
		t.Skip("takes about 30 s")
	}
	bin := filepath.Join(t.TempDir(), "server")
	if out, err := exec.Command("go", "build", "-o", bin, "tutela/backend/cmd/server").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	l, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer l.Close()
	go func() {
		for {
			conn, err := l.Accept()
			if err != nil {
				return
			}
			defer conn.Close()
		}
	}()
	repo, _ := filepath.Abs(filepath.Join("..", "..", ".."))
	cmd := exec.Command(bin)
	cmd.Env = append(envWithout("TUTELA_CONFIG"), "TUTELA_ROOT="+repo, "TUTELA_CONFIG=config/tutela.mainnet.json",
		"TUTELA_SERVER_RPC_URL=http://"+l.Addr().String()+"/KEY67", "TUTELA_START_CHECK_TIMEOUT=10m")
	start := time.Now()
	done := make(chan []byte, 1)
	go func() { out, _ := cmd.CombinedOutput(); done <- out }()
	select {
	case out := <-done:
		took := time.Since(start)
		if !strings.Contains(string(out), "start failed, rpc node") {
			t.Fatalf("output %q", out)
		}
		if took < 25*time.Second || took > 40*time.Second {
			t.Fatalf("refused after %s, want about 30 s", took)
		}
	case <-time.After(50 * time.Second):
		_ = cmd.Process.Kill()
		t.Fatal("the 10m hook widened the limit")
	}
}
