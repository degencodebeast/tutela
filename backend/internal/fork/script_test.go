package fork

import (
	"os"
	"path/filepath"
	"testing"
)

func TestUnderTempDir_acceptsTheTempFolder_refusesTheRepository(t *testing.T) {
	if err := underTempDir(filepath.Join(t.TempDir(), "k")); err != nil {
		t.Errorf("temp folder refused: %v", err)
	}
	wd, _ := os.Getwd()
	if err := underTempDir(filepath.Join(wd, "k")); err == nil {
		t.Error("a key path in the repository was accepted")
	}
}

func TestKeyFile_is0400_andRemovedByGoCode(t *testing.T) {
	path := filepath.Join(t.TempDir(), "keeper.key")
	if _, err := WriteKeyFile(path); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(path); info.Mode().Perm() != 0o400 {
		t.Errorf("mode %o", info.Mode().Perm())
	}
	if _, err := WriteKeyFile(path); err == nil {
		t.Error("an existing file was overwritten")
	}
	if err := RemoveKeeperKey(path); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Error("the key file is still there")
	}
}

// No key file remains in the repository's run folders after a run.
func TestNoKeyFileUnderLogsOrTestResults(t *testing.T) {
	root := filepath.Join("..", "..", "..")
	for _, dir := range []string{"logs", "web/test-results", ".keys"} {
		_ = filepath.WalkDir(filepath.Join(root, dir), func(p string, d os.DirEntry, err error) error {
			if err == nil && !d.IsDir() && filepath.Ext(p) == ".key" {
				t.Errorf("key file left at %s", p)
			}
			return nil
		})
	}
}
