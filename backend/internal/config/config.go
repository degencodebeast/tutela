// Package config loads the shared Tutela config that the server, page and keeper read:
// config/tutela.json, the guard deployment and the guard ABI.
package config

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"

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
	// GuardSetup is the guard with setup, rule, top-up and revoke (TutelaGuard); Guard is the stub that
	// still sends the protect receipts.
	GuardSetup    common.Address
	GuardSetupABI abi.ABI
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
	Deployment    string `json:"deployment"`
	GuardABI      string `json:"guardAbi"`
	GuardSetupABI string `json:"guardSetupAbi"`
}

type deployment struct {
	Guard       common.Address `json:"guard"`
	GuardSetup  common.Address `json:"guardSetup"`
	DeployBlock uint64         `json:"deployBlock"`
}

// ConfigVar names the environment variable that picks the shared config file.
const ConfigVar = "TUTELA_CONFIG"

// ConfigPaths is the fixed list of repository paths that ConfigVar may name. The first is the default.
var ConfigPaths = []string{"config/tutela.json", "config/tutela.mainnet.json"}

// SelectedPath returns the shared config path that ConfigVar picks. Unset gives the fork config. Set but empty is
// an error (a blank value from a host form must not pick the fork by accident). A value outside ConfigPaths is an
// error: the value is never used as a file path.
func SelectedPath() (string, error) {
	v, set := os.LookupEnv(ConfigVar)
	if !set {
		return ConfigPaths[0], nil
	}
	if v == "" {
		return "", fmt.Errorf("%s is set but empty; unset it to use %s", ConfigVar, ConfigPaths[0])
	}
	if slices.Contains(ConfigPaths, v) {
		return v, nil
	}
	return "", fmt.Errorf("%s must be one of %s", ConfigVar, strings.Join(ConfigPaths, ", "))
}

// GuardDeployed reports whether the config names a guard deployment. A mainnet config can start without one.
func (c Config) GuardDeployed() bool { return c.Guard != (common.Address{}) }

// Load reads the shared config from the repository root. ConfigVar picks the file.
func Load(root string) (Config, error) {
	rel, err := SelectedPath()
	if err != nil {
		return Config{}, err
	}
	var f file
	if err := readJSON(filepath.Join(root, rel), &f); err != nil {
		return Config{}, err
	}
	if f.Mode != ModeFork && f.Mode != ModeMainnet {
		return Config{}, fmt.Errorf("config mode %q is neither fork nor mainnet", f.Mode)
	}
	var d deployment
	var guardABI abi.ABI
	if f.Deployment == "" && f.Mode == ModeFork {
		return Config{}, errors.New("fork config needs a deployment (run scripts/deploy-fork.sh)")
	}
	if f.Deployment != "" {
		if err := readJSON(filepath.Join(root, f.Deployment), &d); err != nil {
			return Config{}, fmt.Errorf("guard deployment (run scripts/deploy-fork.sh): %w", err)
		}
		abiFile, err := os.Open(filepath.Join(root, f.GuardABI))
		if err != nil {
			return Config{}, err
		}
		defer abiFile.Close()
		if guardABI, err = abi.JSON(abiFile); err != nil {
			return Config{}, fmt.Errorf("guard ABI: %w", err)
		}
	}
	// The ABI of the guard with setup, rule, top-up and revoke. A config with no guard yet (mainnet before the
	// deploy) or no such ABI file named has none.
	var setupABI abi.ABI
	if f.Deployment != "" && f.GuardSetupABI != "" {
		if setupABI, err = loadABI(filepath.Join(root, f.GuardSetupABI)); err != nil {
			return Config{}, fmt.Errorf("guard setup ABI: %w", err)
		}
	}
	return Config{
		GuardSetup:    d.GuardSetup,
		GuardSetupABI: setupABI,
		Mode:          f.Mode,
		ChainID:       f.ChainID,
		ForkBlock:     f.Fork.BlockNumber,
		ForkLabel:     f.Fork.Label,
		BuilderCode:   f.BuilderCode,
		Spoke:         f.Aave.Spoke,
		Guard:         d.Guard,
		DeployBlock:   d.DeployBlock,
		GuardABI:      guardABI,
	}, nil
}

func loadABI(path string) (abi.ABI, error) {
	f, err := os.Open(path)
	if err != nil {
		return abi.ABI{}, err
	}
	defer f.Close()
	return abi.JSON(f)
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
