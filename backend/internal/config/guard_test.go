package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
)

// The fork config names one guard: the real one. Its ABI is the committed TutelaGuard ABI, and the file that names it
// carries no other guard, no stub ABI and no RPC address (nothing reads one from the config).
func TestLoad_forkConfig_namesOneRealGuardAbi(t *testing.T) {
	unsetConfigVar(t)
	cfg, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	protect, ok := cfg.GuardABI.Methods["protect"]
	if !ok || len(protect.Inputs) != 3 || protect.Inputs[2].Name != "maxRepay" {
		t.Fatalf("GuardABI protect is %+v, want protect(borrower, zeroTip, maxRepay)", protect)
	}
	if _, ok := cfg.GuardABI.Events["Receipt"]; !ok {
		t.Error("GuardABI has no Receipt event")
	}
	if _, ok := cfg.GuardABI.Events["StubReceipt"]; ok {
		t.Error("GuardABI still has the stub receipt event")
	}
	if _, ok := cfg.GuardABI.Methods["budgetLeft"]; !ok {
		t.Error("GuardABI has no budgetLeft")
	}
	if cfg.Guard == (common.Address{}) || cfg.DeployBlock == 0 {
		t.Errorf("guard %s deploy block %d", cfg.Guard, cfg.DeployBlock)
	}
}

func TestSharedConfigFiles_haveNoStubAndNoRPCAddress(t *testing.T) {
	root := repoRoot(t)
	for _, name := range []string{"config/tutela.json", "config/deployments/fork.json"} {
		raw, err := os.ReadFile(filepath.Join(root, name))
		if err != nil {
			t.Fatal(err)
		}
		var top map[string]any
		if err := json.Unmarshal(raw, &top); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		for _, banned := range []string{"guardSetup", "guardSetupAbi"} {
			if _, ok := top[banned]; ok {
				t.Errorf("%s still has the key %q", name, banned)
			}
		}
		if fork, ok := top["fork"].(map[string]any); ok {
			if _, has := fork["rpcUrl"]; has {
				t.Errorf("%s: fork.rpcUrl is read by nothing and is removed", name)
			}
		}
	}
	if _, err := os.Stat(filepath.Join(root, "config/abi/GuardStub.json")); err == nil {
		t.Error("config/abi/GuardStub.json still exists")
	}
	var fork struct {
		GuardAbi string `json:"guardAbi"`
	}
	raw, _ := os.ReadFile(filepath.Join(root, "config/tutela.json"))
	if err := json.Unmarshal(raw, &fork); err != nil || fork.GuardAbi != "config/abi/TutelaGuard.json" {
		t.Errorf("guardAbi is %q (%v), want config/abi/TutelaGuard.json", fork.GuardAbi, err)
	}
}

// A contract change must not leave a stale ABI: the committed ABI is the ABI of the Foundry build (run forge build first).
func TestCommittedGuardAbi_equalsTheFoundryBuildAbi(t *testing.T) {
	root := repoRoot(t)
	read := func(path string, pick func([]byte) (json.RawMessage, error)) any {
		raw, err := os.ReadFile(filepath.Join(root, path))
		if err != nil {
			t.Fatalf("%s: %v (run forge build)", path, err)
		}
		abiJSON, err := pick(raw)
		if err != nil {
			t.Fatal(err)
		}
		var v any
		if err := json.Unmarshal(abiJSON, &v); err != nil {
			t.Fatal(err)
		}
		return v
	}
	committed := read("config/abi/TutelaGuard.json", func(b []byte) (json.RawMessage, error) { return b, nil })
	built := read("out/TutelaGuard.sol/TutelaGuard.json", func(b []byte) (json.RawMessage, error) {
		var a struct {
			ABI json.RawMessage `json:"abi"`
		}
		err := json.Unmarshal(b, &a)
		return a.ABI, err
	})
	got, _ := json.Marshal(committed)
	want, _ := json.Marshal(built)
	if string(got) != string(want) {
		t.Fatal("config/abi/TutelaGuard.json differs from the ABI of the Foundry build: run scripts/deploy-fork.sh")
	}
}
