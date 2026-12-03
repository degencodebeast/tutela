package keeper

import (
	"crypto/ecdsa"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/crypto"
)

// NewTestKey makes a fresh random key, writes it to a 0400 file in a temp folder and returns its path and address.
// No key is written in any source file.
func writeTestKey(t *testing.T, mode os.FileMode) (string, common.Address, *ecdsa.PrivateKey) {
	t.Helper()
	key, err := crypto.GenerateKey()
	if err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(t.TempDir(), "keeper.key")
	if err := os.WriteFile(path, []byte(common.Bytes2Hex(crypto.FromECDSA(key))+"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, mode); err != nil {
		t.Fatal(err)
	}
	return path, crypto.PubkeyToAddress(key.PublicKey), key
}

func TestLoadKey_mode0400_givesTheKey(t *testing.T) {
	path, addr, _ := writeTestKey(t, 0o400)
	key, err := LoadKey(path)
	if err != nil {
		t.Fatal(err)
	}
	if got := crypto.PubkeyToAddress(key.PublicKey); got != addr {
		t.Errorf("address %s, want %s", got, addr)
	}
}

func TestLoadKey_modeWiderThan0400_isRefused_andTheErrorHoldsNoKey(t *testing.T) {
	for _, mode := range []os.FileMode{0o440, 0o404, 0o600, 0o640, 0o644, 0o700} {
		path, _, key := writeTestKey(t, mode)
		_, err := LoadKey(path)
		if err == nil {
			t.Errorf("mode %o accepted", mode)
			continue
		}
		if strings.Contains(err.Error(), common.Bytes2Hex(crypto.FromECDSA(key))) {
			t.Errorf("error holds the key: %v", err)
		}
	}
}

func TestLoadKey_badContent_isRefused_andTheErrorHoldsNoContent(t *testing.T) {
	path := filepath.Join(t.TempDir(), "k")
	const junk = "not-a-key-zzzzzz-secretish"
	if err := os.WriteFile(path, []byte(junk), 0o400); err != nil {
		t.Fatal(err)
	}
	_, err := LoadKey(path)
	if err == nil || strings.Contains(err.Error(), junk) {
		t.Fatalf("err %v", err)
	}
}

func TestLoadKey_emptyPathAndMissingFile_areRefused(t *testing.T) {
	if _, err := LoadKey(""); err == nil {
		t.Error("empty path accepted")
	}
	if _, err := LoadKey(filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Error("missing file accepted")
	}
}
