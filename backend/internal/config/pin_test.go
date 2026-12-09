package config_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
)

// The pinned fork block has one record: the head of FORK_FACTS.md names it, and every fact there was measured at it. A
// local edit of fork.blockNumber (a latest-block run) must never reach a commit, so the config must name the same block.
// The deploy record must come from a deploy on that pinned fork: its block is the pin or a few blocks after it.
func TestPinnedForkBlock_equalsTheBlockForkFactsNames(t *testing.T) {
	root := repoRoot(t)
	recorded := forkFactsPin(t, root)

	var cfg struct {
		Fork struct {
			BlockNumber uint64 `json:"blockNumber"`
		} `json:"fork"`
	}
	readJSON(t, filepath.Join(root, "config/tutela.json"), &cfg)
	if cfg.Fork.BlockNumber != recorded {
		t.Errorf("config/tutela.json fork.blockNumber is %d, FORK_FACTS.md names the pin %d: a local block edit was left in place (put the file back)",
			cfg.Fork.BlockNumber, recorded)
	}

	var deployment struct {
		DeployBlock uint64 `json:"deployBlock"`
	}
	readJSON(t, filepath.Join(root, "config/deployments/fork.json"), &deployment)
	const deployWindow = 1_000
	if deployment.DeployBlock < recorded || deployment.DeployBlock > recorded+deployWindow {
		t.Errorf("config/deployments/fork.json deployBlock is %d, not a deploy on the pinned fork (pin %d, up to %d blocks after it)",
			deployment.DeployBlock, recorded, deployWindow)
	}
}

// forkFactsPin reads the pin from the head of FORK_FACTS.md: "at the pinned block in `config/tutela.json`\n(62,300,000; ...".
func forkFactsPin(t *testing.T, root string) uint64 {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join(root, "FORK_FACTS.md"))
	if err != nil {
		t.Fatal(err)
	}
	m := regexp.MustCompile("at the pinned block in `config/tutela.json`\\s*\\(([0-9,]+);").FindSubmatch(raw)
	if m == nil {
		t.Fatal("FORK_FACTS.md does not name the pinned block in its head")
	}
	n, err := strconv.ParseUint(strings.ReplaceAll(string(m[1]), ",", ""), 10, 64)
	if err != nil {
		t.Fatal(err)
	}
	return n
}

func readJSON(t *testing.T, path string, v any) {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := json.Unmarshal(raw, v); err != nil {
		t.Fatalf("%s: %v", path, err)
	}
}
