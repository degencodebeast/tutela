package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
)

// unsetConfigVar removes TUTELA_CONFIG for the test and puts the old value back after it.
func unsetConfigVar(t *testing.T) {
	t.Helper()
	t.Setenv("TUTELA_CONFIG", "x")
	if err := os.Unsetenv("TUTELA_CONFIG"); err != nil {
		t.Fatal(err)
	}
}

func repoRoot(t *testing.T) string {
	t.Helper()
	root, err := filepath.Abs(filepath.Join("..", "..", ".."))
	if err != nil {
		t.Fatal(err)
	}
	return root
}

func TestLoad_noConfigVar_readsForkConfigWithGuard(t *testing.T) {
	unsetConfigVar(t)
	cfg, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Mode != config.ModeFork || !cfg.GuardDeployed() || cfg.ForkLabel == "" {
		t.Fatalf("fork config: mode %q, guard deployed %v, label %q", cfg.Mode, cfg.GuardDeployed(), cfg.ForkLabel)
	}
}

// A mainnet config that names no deployment still starts, with no guard and no fork label.
func TestLoad_mainnetConfigWithoutDeployment_startsWithoutGuardAndWithoutForkLabel(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"mode":"mainnet","chainId":8453,"builderCode":{"value":"bc_x","isTestValue":false},"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"}}`
	if err := os.WriteFile(filepath.Join(root, "config/tutela.mainnet.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Mode != config.ModeMainnet || cfg.ChainID != 8453 {
		t.Fatalf("mode %q chain %d", cfg.Mode, cfg.ChainID)
	}
	if cfg.GuardDeployed() || cfg.Guard != (common.Address{}) {
		t.Fatal("a mainnet config with no deployment must have no guard")
	}
	if cfg.ForkLabel != "" || cfg.ForkBlock != 0 {
		t.Fatalf("mainnet config carries fork data: %q %d", cfg.ForkLabel, cfg.ForkBlock)
	}
}

// The committed mainnet config names the deployed guard and its deploy block, reads the guard ABI, and carries no fork data.
func TestLoad_committedMainnetConfig_namesTheDeployedGuard(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	cfg, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.Mode != config.ModeMainnet || cfg.ChainID != 8453 {
		t.Fatalf("mode %q chain %d", cfg.Mode, cfg.ChainID)
	}
	want := common.HexToAddress("0x4542E059B49391e515977D17F1E1E17bEcF8E493")
	if !cfg.GuardDeployed() || cfg.Guard != want {
		t.Fatalf("guard %s, want %s", cfg.Guard, want)
	}
	if cfg.Guard.Hex() != "0x4542E059B49391e515977D17F1E1E17bEcF8E493" {
		t.Fatalf("guard %s is not in checksum form", cfg.Guard.Hex())
	}
	if cfg.DeployBlock != 68584132 {
		t.Fatalf("deploy block %d, want 68584132", cfg.DeployBlock)
	}
	if _, ok := cfg.GuardABI.Methods["revoke"]; !ok {
		t.Fatal("the guard ABI has no revoke")
	}
	if cfg.ForkLabel != "" || cfg.ForkBlock != 0 {
		t.Fatalf("mainnet config carries fork data: %q %d", cfg.ForkLabel, cfg.ForkBlock)
	}
	if cfg.Guard == forkGuard(t) {
		t.Fatal("the mainnet guard equals the fork guard")
	}
}

func forkGuard(t *testing.T) common.Address {
	t.Helper()
	unsetConfigVar(t)
	fork, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	return fork.Guard
}

// The public deployment record holds the guard, the deploy block and the contract name, and no other address.
func TestCommittedMainnetDeploymentRecord_holdsOnlyTheGuardAndTheDeployBlock(t *testing.T) {
	raw, err := os.ReadFile(filepath.Join(repoRoot(t), "config/deployments/mainnet.json"))
	if err != nil {
		t.Fatal(err)
	}
	var rec map[string]any
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatal(err)
	}
	if len(rec) != 3 || rec["contract"] != "TutelaGuard" || rec["guard"] != "0x4542E059B49391e515977D17F1E1E17bEcF8E493" || rec["deployBlock"] != float64(68584132) {
		t.Fatalf("deployment record %v", rec)
	}
}

func TestLoad_mainnetAndForkFilesShareTheSpoke_forkKeepsTheTestBuilderCode(t *testing.T) {
	root := repoRoot(t)
	t.Setenv("TUTELA_CONFIG", "config/tutela.json")
	fork, err := config.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	main, err := config.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if fork.Spoke != main.Spoke {
		t.Fatalf("spoke differs: %v %v", fork.Spoke, main.Spoke)
	}
	// The fork keeps the marked test code; mainnet carries the registered one.
	if !fork.BuilderCode.IsTestValue || main.BuilderCode.IsTestValue || main.BuilderCode.Value == fork.BuilderCode.Value {
		t.Fatalf("builder codes: fork %+v, mainnet %+v; want a marked test value on the fork and a registered one on mainnet",
			fork.BuilderCode, main.BuilderCode)
	}
}

func writeConfig(t *testing.T, body string) string {
	t.Helper()
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(root, "config", "tutela.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	return root
}

func TestLoad_forkModeWithoutDeployment_stillFails(t *testing.T) {
	unsetConfigVar(t)
	root := writeConfig(t, `{"mode":"fork","chainId":8453,"fork":{"blockNumber":1,"label":"x"},"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"},"deployment":"config/deployments/missing.json","guardAbi":"config/abi/TutelaGuard.json"}`)
	if _, err := config.Load(root); err == nil {
		t.Fatal("fork mode with a missing deployment must fail")
	}
	root = writeConfig(t, `{"mode":"fork","chainId":8453,"fork":{"blockNumber":1,"label":"x"},"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"}}`)
	if _, err := config.Load(root); err == nil || !strings.Contains(err.Error(), "deployment") {
		t.Fatalf("fork mode with no deployment key must fail naming it, got %v", err)
	}
}

func TestLoad_configVarOutsideTheFixedList_stopsWithClearMessage(t *testing.T) {
	for _, bad := range []string{"config/other.json", "../etc/passwd", "/etc/passwd", "config/tutela.json/../x.json", "tutela.json"} {
		t.Setenv("TUTELA_CONFIG", bad)
		_, err := config.Load(repoRoot(t))
		if err == nil || !strings.Contains(err.Error(), "TUTELA_CONFIG") || !strings.Contains(err.Error(), "config/tutela.mainnet.json") {
			t.Fatalf("value %q: want a message naming TUTELA_CONFIG and the allowed paths, got %v", bad, err)
		}
	}
}

func TestLoad_mainnetModeWithGuardDeployment_readsIt(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	root := t.TempDir()
	must := func(p, body string) {
		full := filepath.Join(root, p)
		_ = os.MkdirAll(filepath.Dir(full), 0o755)
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	must("config/tutela.mainnet.json", `{"mode":"mainnet","chainId":8453,"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"},"deployment":"config/deployments/mainnet.json","guardAbi":"config/abi/g.json"}`)
	must("config/deployments/mainnet.json", `{"guard":"0x00000000000000000000000000000000000000AA","deployBlock":77}`)
	must("config/abi/g.json", `[]`)
	cfg, err := config.Load(root)
	if err != nil {
		t.Fatal(err)
	}
	if !cfg.GuardDeployed() || cfg.DeployBlock != 77 {
		t.Fatalf("guard %s block %d", cfg.Guard, cfg.DeployBlock)
	}
}

func TestLoad_configVarSetButEmpty_isRefusedWithAClearMessage(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "")
	_, err := config.Load(repoRoot(t))
	if err == nil || !strings.Contains(err.Error(), "TUTELA_CONFIG is set but empty; unset it to use config/tutela.json") {
		t.Fatalf("got %v", err)
	}
}

// writeMainnet writes a mainnet config with a guard deployment and, when abiPath is not empty, the guardAbi key naming
// it. The ABI file itself is written only when abiBody is not empty.
func writeMainnet(t *testing.T, abiKey, abiPath, abiBody string) string {
	t.Helper()
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	root := t.TempDir()
	must := func(p, body string) {
		full := filepath.Join(root, p)
		_ = os.MkdirAll(filepath.Dir(full), 0o755)
		if err := os.WriteFile(full, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	abiField := ""
	if abiKey != "" {
		abiField = `,"guardAbi":"` + abiPath + `"`
	}
	must("config/tutela.mainnet.json", `{"mode":"mainnet","chainId":8453,"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"},"deployment":"config/deployments/mainnet.json"`+abiField+`}`)
	must("config/deployments/mainnet.json", `{"guard":"0x00000000000000000000000000000000000000AA","deployBlock":77}`)
	if abiBody != "" {
		must(abiPath, abiBody)
	}
	return root
}

// A deployment with no guardAbi key started before and failed later with 502 on the guard routes: Load refuses it.
func TestLoad_deploymentWithoutGuardAbiKey_isRefusedAtStartWithAClearMessage(t *testing.T) {
	for name, root := range map[string]string{
		"no key":    writeMainnet(t, "", "", ""),
		"empty key": writeMainnet(t, "guardAbi", "", ""),
	} {
		_, err := config.Load(root)
		if err == nil || !strings.Contains(err.Error(), "config names a guard deployment but no guardAbi") {
			t.Errorf("%s: want the no-guardAbi refusal, got %v", name, err)
		}
	}
}

// The f.Deployment branch reads the ABI file it names: a missing file stops Load and names the guard ABI.
func TestLoad_deploymentWithMissingAbiFile_isRefusedNamingTheGuardAbi(t *testing.T) {
	_, err := config.Load(writeMainnet(t, "guardAbi", "config/abi/missing.json", ""))
	if err == nil || !strings.Contains(err.Error(), "guard ABI") || !strings.Contains(err.Error(), "missing.json") {
		t.Fatalf("want a guard ABI error naming the file, got %v", err)
	}
}

// A mainnet config may never carry the fork's marked test Builder Code: the keeper and the page would attribute every
// mainnet call to a code nobody registered. Load refuses it at start.
func TestLoad_mainnetConfigWithTestBuilderCode_isRefused(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"mode":"mainnet","chainId":8453,"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"},` +
		`"builderCode":{"value":"bc_tutela_test","isTestValue":true}}`
	if err := os.WriteFile(filepath.Join(root, "config/tutela.mainnet.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := config.Load(root)
	if err == nil || !strings.Contains(err.Error(), "test Builder Code") {
		t.Fatalf("Load = %v, want a refusal naming the test Builder Code", err)
	}
}

// The known test Builder Code is refused on mainnet even when its flag says it is not a test value.
func TestLoad_mainnetConfigWithTheTestCodeUnflagged_isRefused(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	root := t.TempDir()
	if err := os.MkdirAll(filepath.Join(root, "config"), 0o755); err != nil {
		t.Fatal(err)
	}
	body := `{"mode":"mainnet","chainId":8453,"aave":{"spoke":"0x17905Db0e4A3514467539956c084180616AE7B8D"},` +
		`"builderCode":{"value":"` + config.TestBuilderCode + `","isTestValue":false}}`
	if err := os.WriteFile(filepath.Join(root, "config/tutela.mainnet.json"), []byte(body), 0o644); err != nil {
		t.Fatal(err)
	}
	_, err := config.Load(root)
	if err == nil || !strings.Contains(err.Error(), "test Builder Code") {
		t.Fatalf("Load = %v, want a refusal naming the test Builder Code", err)
	}
}

// The fork config carries the known test Builder Code, so the mainnet refusal and the fork value name the same string.
func TestLoad_forkConfig_carriesTheKnownTestBuilderCode(t *testing.T) {
	cfg, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.BuilderCode.Value != config.TestBuilderCode || !cfg.BuilderCode.IsTestValue {
		t.Fatalf("fork Builder Code %+v, want %q flagged as a test value", cfg.BuilderCode, config.TestBuilderCode)
	}
}

// The committed mainnet config carries the registered Builder Code, not the test value.
func TestLoad_committedMainnetConfig_carriesTheRegisteredBuilderCode(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	cfg, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if cfg.BuilderCode.Value != "bc_kly0e8ts" || cfg.BuilderCode.IsTestValue {
		t.Fatalf("mainnet Builder Code %+v, want bc_kly0e8ts, not a test value", cfg.BuilderCode)
	}
}

// The committed mainnet config names the keeper's gas wallet (an address only; the key stays with the builder). The
// fork config names none: the fork keeper uses a fresh key per run.
func TestLoad_committedMainnetConfig_namesTheKeeperAccount_forkNamesNone(t *testing.T) {
	t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
	mainnet, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if mainnet.Keeper != common.HexToAddress("0xCd7c69936C854757A70649E824CE47cCcD95B9f9") {
		t.Errorf("mainnet keeper %s", mainnet.Keeper)
	}
	unsetConfigVar(t)
	fork, err := config.Load(repoRoot(t))
	if err != nil {
		t.Fatal(err)
	}
	if fork.Keeper != (common.Address{}) {
		t.Errorf("fork keeper %s, want none", fork.Keeper)
	}
}
