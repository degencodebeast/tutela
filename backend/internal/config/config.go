// Package config loads the shared Tutela config that the server, page and keeper read:
// config/tutela.json, the guard deployment and the guard ABI.
package config

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
)

// Mode is where the guard lives: a local copy of Base, or Base mainnet.
type Mode string

const (
	ModeFork    Mode = "fork"
	ModeMainnet Mode = "mainnet"
)

type Config struct {
	Mode        Mode
	ChainID     uint64
	ForkBlock   uint64
	ForkLabel   string
	BuilderCode BuilderCode
	Spoke       common.Address
	Guard       common.Address
	DeployBlock uint64
	GuardABI    abi.ABI
}

// BuilderCode is the Base Builder Code. On the fork it is a marked test value.
type BuilderCode struct {
	Value       string `json:"value"`
	IsTestValue bool   `json:"isTestValue"`
}

type file struct {
	Mode    Mode   `json:"mode"`
	ChainID uint64 `json:"chainId"`
	Fork    struct {
		BlockNumber uint64 `json:"blockNumber"`
		Label       string `json:"label"`
	} `json:"fork"`
	BuilderCode BuilderCode `json:"builderCode"`
	Aave        struct {
		Spoke common.Address `json:"spoke"`
	} `json:"aave"`
	Deployment string `json:"deployment"`
	GuardABI   string `json:"guardAbi"`
}

type deployment struct {
	Guard       common.Address `json:"guard"`
	DeployBlock uint64         `json:"deployBlock"`
}

// Load reads the shared config from the repository root.
func Load(root string) (Config, error) {
	var f file
	if err := readJSON(filepath.Join(root, "config", "tutela.json"), &f); err != nil {
		return Config{}, err
	}
	if f.Mode != ModeFork && f.Mode != ModeMainnet {
		return Config{}, fmt.Errorf("config mode %q is neither fork nor mainnet", f.Mode)
	}
	var d deployment
	if err := readJSON(filepath.Join(root, f.Deployment), &d); err != nil {
		return Config{}, fmt.Errorf("guard deployment (run scripts/deploy-fork.sh): %w", err)
	}
	abiFile, err := os.Open(filepath.Join(root, f.GuardABI))
	if err != nil {
		return Config{}, err
	}
	defer abiFile.Close()
	guardABI, err := abi.JSON(abiFile)
	if err != nil {
		return Config{}, fmt.Errorf("guard ABI: %w", err)
	}
	return Config{
		Mode:        f.Mode,
		ChainID:     f.ChainID,
		ForkBlock:   f.Fork.BlockNumber,
		ForkLabel:   f.Fork.Label,
		BuilderCode: f.BuilderCode,
		Spoke:       f.Aave.Spoke,
		Guard:       d.Guard,
		DeployBlock: d.DeployBlock,
		GuardABI:    guardABI,
	}, nil
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	if err := json.Unmarshal(b, v); err != nil {
		return fmt.Errorf("%s: %w", path, err)
	}
	return nil
}
