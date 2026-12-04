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
	dir, err := os.MkdirTemp("", keyDirPrefix)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	path := filepath.Join(dir, keyFileName)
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

// The remover deletes the exact key file of the exact shape and nothing else.
func TestRemoveKeeperKey_removesOnlyTheKeyFile_nothingElseInTheFolderOrElsewhere(t *testing.T) {
	dir, err := os.MkdirTemp("", keyDirPrefix)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	key := filepath.Join(dir, keyFileName)
	other := filepath.Join(dir, "other.txt")
	if _, err := WriteKeyFile(key); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(other, []byte("keep me"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := RemoveKeeperKey(other); err == nil {
		t.Error("another file in the key folder was accepted")
	}
	if _, err := os.Stat(other); err != nil {
		t.Fatal("the other file was removed")
	}
	if err := RemoveKeeperKey(key); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(other); err != nil {
		t.Error("the other file was removed with the key")
	}
	if _, err := os.Stat(dir); err != nil {
		t.Error("a folder that still holds another file was removed")
	}
}

func TestRemoveKeeperKey_refusesOtherShapes(t *testing.T) {
	plain := filepath.Join(t.TempDir(), keyFileName) // a temp folder without the prefix
	if err := os.WriteFile(plain, []byte("x"), 0o400); err != nil {
		t.Fatal(err)
	}
	wd, _ := os.Getwd()
	for _, p := range []string{plain, filepath.Join(wd, keyDirPrefix+"x", keyFileName), "/etc/passwd", filepath.Join(t.TempDir(), keyDirPrefix+"x", "..", keyFileName)} {
		if err := RemoveKeeperKey(p); err == nil {
			t.Errorf("%s accepted", p)
		}
	}
	if _, err := os.Stat(plain); err != nil {
		t.Error("a file outside the shape was removed")
	}
	// A key-shaped file with a wider mode is not a key this tool made.
	dir, _ := os.MkdirTemp("", keyDirPrefix)
	defer os.RemoveAll(dir)
	wide := filepath.Join(dir, keyFileName)
	_ = os.WriteFile(wide, []byte("x"), 0o644)
	if err := RemoveKeeperKey(wide); err == nil {
		t.Error("a file with mode 0644 was removed")
	}
}
