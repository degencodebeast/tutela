package main

import (
	"bytes"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
)

// The keeper refuses to start when its key file can be read by other users, and says nothing of the key.
func TestKeeperBinary_refusesAKeyFileWiderThan0400_beforeAnyNetworkCall(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "keeper")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	key, _ := crypto.GenerateKey()
	hexKey := common.Bytes2Hex(crypto.FromECDSA(key))
	for _, mode := range []os.FileMode{0o440, 0o600, 0o644} {
		path := filepath.Join(t.TempDir(), "k")
		if err := os.WriteFile(path, []byte(hexKey), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.Chmod(path, mode); err != nil {
			t.Fatal(err)
		}
		cmd := exec.Command(bin, "-once")
		// The RPC address is a closed local port: a start that reached the network would fail with another message.
		cmd.Env = []string{"TUTELA_KEEPER_RPC_URL=http://127.0.0.1:1", "KEEPER_KEY_FILE=" + path}
		var out bytes.Buffer
		cmd.Stderr, cmd.Stdout = &out, &out
		err := cmd.Run()
		if err == nil {
			t.Errorf("mode %o: the keeper started", mode)
		}
		if !strings.Contains(out.String(), "0400") || strings.Contains(out.String(), hexKey[:16]) || strings.Contains(out.String(), "rpc") {
			t.Errorf("mode %o: output %q", mode, out.String())
		}
	}
}

// The main path builds every RPC client with keeper.DialClient (a deadline on each request), never a plain dial.
func TestKeeperMain_buildsItsClientsWithDialClient(t *testing.T) {
	src, err := os.ReadFile("main.go")
	if err != nil {
		t.Fatal(err)
	}
	text := string(src)
	if !strings.Contains(text, "keeper.DialClient(ctx, u, perRequest)") || strings.Contains(text, "rpc.DialContext(") {
		t.Error("main.go does not build its RPC clients with keeper.DialClient")
	}
}

// A list with an empty item stops the start with a message that does not print the value; the main path redacts each log address alone.
func TestKeeperBinary_logListWithAnEmptyItem_isAStartError_withoutTheValue(t *testing.T) {
	bin := filepath.Join(t.TempDir(), "keeper")
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build: %v\n%s", err, out)
	}
	cmd := exec.Command(bin, "-once")
	cmd.Env = []string{"TUTELA_KEEPER_RPC_URL=http://127.0.0.1:1", "KEEPER_KEY_FILE=/nonexistent", "TUTELA_LOG_RPC_URL=http://logone.invalid/secret1,, http://logtwo.invalid/secret2"}
	var out bytes.Buffer
	cmd.Stderr, cmd.Stdout = &out, &out
	if err := cmd.Run(); err == nil {
		t.Fatal("the keeper started with an empty list item")
	}
	if !strings.Contains(out.String(), "TUTELA_LOG_RPC_URL") || strings.Contains(out.String(), "secret") || strings.Contains(out.String(), "logone") {
		t.Errorf("output %q", out.String())
	}
	src, _ := os.ReadFile("main.go")
	if !strings.Contains(string(src), "for _, u := range env.LogRPCURLs") || !strings.Contains(string(src), "redact.Writer(logOut, u)") {
		t.Error("main.go does not redact each log address alone")
	}
}
