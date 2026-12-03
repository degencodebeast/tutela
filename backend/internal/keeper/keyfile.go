package keeper

import (
	"crypto/ecdsa"
	"errors"
	"fmt"
	"os"
	"strings"

	"github.com/ethereum/go-ethereum/crypto"
)

// KeyFileVar names the environment variable that holds the path of the signing key file. The key itself is never in
// an environment value, a config file, a log or an error.
const KeyFileVar = "KEEPER_KEY_FILE"

// LoadKey reads the signing key (64 hex characters, with or without 0x) from the file at path. It refuses a file
// whose mode is wider than 0400. Errors name the path and the mode, never the content.
func LoadKey(path string) (*ecdsa.PrivateKey, error) {
	if path == "" {
		return nil, errors.New(KeyFileVar + " is not set")
	}
	info, err := os.Stat(path)
	if err != nil {
		return nil, errors.New("cannot read the key file: " + pathError(err))
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("the key file is not a regular file")
	}
	if info.Mode().Perm()&^0o400 != 0 {
		return nil, fmt.Errorf("the key file mode is %04o; it must be 0400 (owner read only)", info.Mode().Perm())
	}
	raw, err := os.ReadFile(path)
	if err != nil {
		return nil, errors.New("cannot read the key file: " + pathError(err))
	}
	key, err := crypto.HexToECDSA(strings.TrimPrefix(strings.TrimSpace(string(raw)), "0x"))
	if err != nil {
		return nil, errors.New("the key file does not hold a 64 character hex key")
	}
	return key, nil
}

func pathError(err error) string {
	var pe *os.PathError
	if errors.As(err, &pe) {
		return pe.Err.Error()
	}
	return "error"
}
