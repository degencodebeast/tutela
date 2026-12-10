// Package buildctx tests backend/Dockerfile.dockerignore: which files may enter the image build context.
// Docker is not needed: a small matcher applies the ignore rules (last match wins, "!" re-includes, "*" stays in
// one path segment, "**" crosses segments, a match on a parent folder covers its files).
package buildctx_test

import (
	"io/fs"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"tutela/backend/internal/config"
)

type rule struct {
	re     *regexp.Regexp
	negate bool
}

func compile(pattern string) *regexp.Regexp {
	var b strings.Builder
	b.WriteString("^")
	for i := 0; i < len(pattern); i++ {
		switch c := pattern[i]; c {
		case '*':
			if i+1 < len(pattern) && pattern[i+1] == '*' {
				i++
				if i+1 < len(pattern) && pattern[i+1] == '/' {
					i++
					b.WriteString("(?:.*/)?")
				} else {
					b.WriteString(".*")
				}
			} else {
				b.WriteString("[^/]*")
			}
		case '?':
			b.WriteString("[^/]")
		default:
			b.WriteString(regexp.QuoteMeta(string(c)))
		}
	}
	b.WriteString("$")
	return regexp.MustCompile(b.String())
}

func load(t *testing.T) []rule { return loadFile(t, "Dockerfile.dockerignore") }

func loadFile(t *testing.T, name string) []rule {
	t.Helper()
	raw, err := os.ReadFile(filepath.Join("..", "..", name))
	if err != nil {
		t.Fatal(err)
	}
	var rules []rule
	for _, line := range strings.Split(string(raw), "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "#") {
			continue
		}
		negate := strings.HasPrefix(line, "!")
		line = strings.TrimPrefix(strings.TrimPrefix(line, "!"), "/")
		rules = append(rules, rule{re: compile(line), negate: negate})
	}
	return rules
}

// included reports whether a path (relative to the repository root, with "/") enters the build context.
func included(rules []rule, path string) bool {
	in := true
	parts := strings.Split(path, "/")
	for _, r := range rules {
		matched := false
		for n := 1; n <= len(parts) && !matched; n++ {
			matched = r.re.MatchString(strings.Join(parts[:n], "/"))
		}
		if matched {
			in = r.negate
		}
	}
	return in
}

func TestBuildContext_secretsAndPrivateFoldersCannotEnter(t *testing.T) {
	rules := load(t)
	denied := []string{
		".env", ".env.local", "backend/.env", "backend/cmd/server/.env", "backend/internal/config/prod.env",
		"config/.env", "key.pem", "backend/server.key", "backend/internal/x/deploy.pem", "config/wallet.p12",
		"keystore/UTC--2026-12-02--abc", "backend/keystore.json", "backend/internal/x/UTC--1",
		".hidden-notes/log.txt", "backend/.hidden-notes/notes.md", ".git/config", "backend/.git/HEAD",
		"web/app/page.tsx", "logs/anvil.pid", "contracts/src/Guard.sol", "lib/forge-std/README.md",
		"config/tutela.json", "config/deployments/fork.json", "docs/guard-limits.json",
		"backend/internal/config/config_test.go", "backend/bin/server", "backend/Dockerfile.dockerignore.bak",
		"id_rsa", "backend/id_ed25519",
		"backend/internal/.hidden-notes/notes.md", "backend/cmd/server/.hidden-notes/notes.md", "backend/internal/config/.dotfile", "backend/.hidden/x",
	}
	for _, p := range denied {
		if included(rules, p) {
			t.Errorf("%s would enter the build context", p)
		}
	}
}

// The config files the mainnet config names: the config itself, its deployment record and the guard ABI. Without the last
// two in the image the server stops at start.
var mainnetConfigInputs = map[string]bool{
	"config/tutela.mainnet.json":      true,
	"config/deployments/mainnet.json": true,
	"config/abi/TutelaGuard.json":     true,
}

func TestBuildContext_theBuildInputsDoEnter(t *testing.T) {
	rules := load(t)
	for _, p := range []string{
		"backend/go.mod", "backend/go.sum", "backend/deps.go", "backend/cmd/server/main.go",
		"backend/internal/config/config.go", "backend/internal/chaincheck/chaincheck.go", "config/tutela.mainnet.json",
		"config/deployments/mainnet.json", "config/abi/TutelaGuard.json",
	} {
		if !included(rules, p) {
			t.Errorf("%s is needed by the build but is ignored", p)
		}
	}
}

// Walks the real tree: every file that would enter the context is a build input, and none looks like a secret.
func TestBuildContext_realTree_onlyBuildInputsAndNoSecretNames(t *testing.T) {
	rules := load(t)
	root := filepath.Join("..", "..", "..")
	secretName := regexp.MustCompile(`(?i)(\.env|\.key|\.pem|keystore|^UTC--|id_rsa|id_ed25519)`)
	count := 0
	err := filepath.WalkDir(root, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			return nil
		}
		rel, _ := filepath.Rel(root, path)
		rel = filepath.ToSlash(rel)
		if d.IsDir() {
			if rel == "web/node_modules" || rel == ".git" || strings.HasPrefix(rel, "lib/") || strings.HasPrefix(rel, ".worktrees") || rel == "web/.next" {
				return filepath.SkipDir
			}
			return nil
		}
		if !included(rules, rel) {
			return nil
		}
		count++
		if !strings.HasPrefix(rel, "backend/") && !mainnetConfigInputs[rel] {
			t.Errorf("%s enters the context but is not a build input", rel)
		}
		if secretName.MatchString(filepath.Base(rel)) {
			t.Errorf("%s enters the context and its name looks like a secret", rel)
		}
		return nil
	})
	if err != nil {
		t.Fatal(err)
	}
	if count == 0 {
		t.Fatal("no file enters the context: the rules are wrong")
	}
}

// The keeper image reads its own deny-all file. The key, env files and keystores stay out; the keeper sources and the
// shared guard ABI go in.
func TestKeeperBuildContext_keysStayOut_keeperInputsEnter(t *testing.T) {
	rules := loadFile(t, "Dockerfile.keeper.dockerignore")
	for _, p := range []string{"keeper.key", "backend/keeper.key", "config/keeper.pem", ".env", "backend/cmd/keeper/.env", "backend/cmd/server/main.go",
		"backend/internal/keeper/keeper_test.go", "config/tutela.json", "config/deployments/fork.json", "web/app/page.tsx", "logs/keeper.log"} {
		if included(rules, p) {
			t.Errorf("%s would enter the keeper build context", p)
		}
	}
	for _, p := range []string{"backend/go.mod", "backend/go.sum", "backend/cmd/keeper/main.go", "backend/internal/keeper/keeper.go",
		"backend/internal/config/config.go", "config/tutela.mainnet.json", "config/abi/TutelaGuard.json", "config/deployments/mainnet.json"} {
		if !included(rules, p) {
			t.Errorf("%s is needed by the keeper build but is ignored", p)
		}
	}
}

// The images start the server and the keeper with TUTELA_CONFIG=config/tutela.mainnet.json against a root that holds only
// the files each build context lets in. Copy exactly those files into an empty root and run the real config loader on it:
// a file the loader reads for mainnet (the config, the deployment record, the guard ABI) that a .dockerignore leaves out
// stops it, so the image would fail at start. The list is never written here: it is whatever the loader needs.
func TestBuildContext_mainnetConfigLoadsFromOnlyTheFilesEachImageGets(t *testing.T) {
	repo := filepath.Join("..", "..", "..")
	for _, name := range []string{"Dockerfile.dockerignore", "Dockerfile.keeper.dockerignore"} {
		rules := loadFile(t, name)
		root := t.TempDir()
		err := filepath.WalkDir(filepath.Join(repo, "config"), func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return err
			}
			rel, _ := filepath.Rel(repo, path)
			rel = filepath.ToSlash(rel)
			if !included(rules, rel) {
				return nil
			}
			body, err := os.ReadFile(path)
			if err != nil {
				return err
			}
			dst := filepath.Join(root, filepath.FromSlash(rel))
			if err := os.MkdirAll(filepath.Dir(dst), 0o755); err != nil {
				return err
			}
			return os.WriteFile(dst, body, 0o644)
		})
		if err != nil {
			t.Fatal(err)
		}
		t.Setenv("TUTELA_CONFIG", "config/tutela.mainnet.json")
		cfg, err := config.Load(root)
		if err != nil {
			t.Errorf("%s: the image's config files do not load: %v", name, err)
			continue
		}
		if !cfg.GuardDeployed() {
			t.Errorf("%s: the image loads no guard address", name)
		}
	}
}
