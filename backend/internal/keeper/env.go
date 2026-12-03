package keeper

import (
	"errors"
	"fmt"
	"math/big"
)

// Names of the environment values the keeper reads. The two URLs and the key path can be secret; none is ever logged.
const (
	BackupRPCVar    = "TUTELA_KEEPER_BACKUP_RPC_URL"
	HeartbeatURLVar = "KEEPER_HEARTBEAT_URL"
	AlertURLVar     = "KEEPER_ALERT_URL"
	LowGasVar       = "KEEPER_LOW_GAS_WEI"
)

// Env is what the keeper reads from the environment at start, besides the main RPC address.
type Env struct {
	KeyFile      string
	BackupRPCURL string
	HeartbeatURL string
	AlertURL     string
	LowGasWei    *big.Int // nil: the default level
}

// ReadEnv reads the keeper's environment through get. The key file is required; the rest may be empty.
func ReadEnv(get func(string) string) (Env, error) {
	e := Env{KeyFile: get(KeyFileVar), BackupRPCURL: get(BackupRPCVar), HeartbeatURL: get(HeartbeatURLVar), AlertURL: get(AlertURLVar)}
	if e.KeyFile == "" {
		return Env{}, errors.New(KeyFileVar + " is not set")
	}
	if v := get(LowGasVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() < 0 {
			return Env{}, fmt.Errorf("%s must be a whole number of wei", LowGasVar)
		}
		e.LowGasWei = n
	}
	return e, nil
}

// Secrets lists the environment values that must never appear in a log line or an error.
func (e Env) Secrets() []string {
	var out []string
	for _, v := range []string{e.BackupRPCURL, e.HeartbeatURL, e.AlertURL} {
		if v != "" {
			out = append(out, v)
		}
	}
	return out
}
