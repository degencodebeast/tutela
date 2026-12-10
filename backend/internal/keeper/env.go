package keeper

import (
	"errors"
	"fmt"
	"math/big"
	"strings"
	"time"
)

// Names of the environment values the keeper reads. The two URLs and the key path can be secret; none is ever logged.
const (
	BackupRPCVar    = "TUTELA_KEEPER_BACKUP_RPC_URL"
	HeartbeatURLVar = "TUTELA_KEEPER_HEARTBEAT_URL"
	AlertURLVar     = "TUTELA_KEEPER_ALERT_URL"
	LowGasVar       = "TUTELA_KEEPER_LOW_GAS_WEI"
	WaitBlocksVar   = "TUTELA_KEEPER_WAIT_BLOCKS"
	// LogRPCVar is an optional node that answers eth_getLogs (and the head that clamps a log range) first; no send, nonce, receipt,
	// gas, simulation or other read goes to it. LogRangeVar is the most blocks of one log query (default 10,000).
	LogRPCVar = "TUTELA_LOG_RPC_URL"
	// PollVar is how often the keeper looks for a new block, in whole seconds (default 1). Each look costs one head read.
	PollVar         = "TUTELA_KEEPER_POLL_SECONDS"
	LogRangeVar     = "TUTELA_LOG_RANGE"
	MaxCostVar      = "TUTELA_KEEPER_MAX_COST_WEI"
	CallTimeoutVar  = "TUTELA_KEEPER_CALL_TIMEOUT_SECONDS"  // per RPC request, default 20
	CycleTimeoutVar = "TUTELA_KEEPER_CYCLE_TIMEOUT_SECONDS" // per read operation and per cycle, default 120
)

// MaxLogRange is the largest TUTELA_LOG_RANGE: no node serves more, and a larger value only risks an overflow.
const MaxLogRange = 100_000

// Env is what the keeper reads from the environment at start, besides the main RPC address.
type Env struct {
	KeyFile      string
	BackupRPCURL string
	HeartbeatURL string
	AlertURL     string
	LowGasWei    *big.Int      // nil: the default level
	Poll         time.Duration // 0: the default (1 s)
	LogRPCURLs   []string      // empty: logs come from the main nodes; else tried in order before them
	LogRange     uint64        // 0: the default (10,000 blocks)
	WaitBlocks   uint64        // 0: the default (100 blocks, about 20 s)
	MaxCost      *big.Int      // nil: DefaultMaxCostWei
	CallTimeout  time.Duration // 0: DefaultCallTimeout
	CycleTimeout time.Duration // 0: DefaultCycleTimeout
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
	if v := get(WaitBlocksVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 || !n.IsUint64() {
			return Env{}, fmt.Errorf("%s must be a whole number of blocks above 0", WaitBlocksVar)
		}
		e.WaitBlocks = n.Uint64()
	}
	if v := get(LogRPCVar); v != "" {
		for _, item := range strings.Split(v, ",") {
			if item = strings.TrimSpace(item); item == "" {
				return Env{}, errors.New(LogRPCVar + " has an empty item; give a comma-separated list of addresses") // never the value
			}
			e.LogRPCURLs = append(e.LogRPCURLs, item)
		}
	}
	if v := get(LogRangeVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 || !n.IsUint64() || n.Uint64() > MaxLogRange {
			return Env{}, fmt.Errorf("%s must be a whole number of blocks from 1 to %d", LogRangeVar, MaxLogRange)
		}
		e.LogRange = n.Uint64()
	}
	if v := get(PollVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 || !n.IsInt64() || n.Int64() > 3600 {
			return Env{}, fmt.Errorf("%s must be a whole number of seconds from 1 to 3600", PollVar)
		}
		e.Poll = time.Duration(n.Int64()) * time.Second
	}
	if v := get(MaxCostVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 {
			return Env{}, fmt.Errorf("%s must be a whole number of wei above 0 (the total cost cap of one transaction)", MaxCostVar)
		}
		e.MaxCost = n
	}
	if v := get(CallTimeoutVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 || !n.IsInt64() || n.Int64() > 3600 {
			return Env{}, fmt.Errorf("%s must be a whole number of seconds from 1 to 3600", CallTimeoutVar)
		}
		e.CallTimeout = time.Duration(n.Int64()) * time.Second
	}
	if v := get(CycleTimeoutVar); v != "" {
		n, ok := new(big.Int).SetString(v, 10)
		if !ok || n.Sign() <= 0 || !n.IsInt64() || n.Int64() > 3600 {
			return Env{}, fmt.Errorf("%s must be a whole number of seconds from 1 to 3600", CycleTimeoutVar)
		}
		e.CycleTimeout = time.Duration(n.Int64()) * time.Second
	}
	return e, nil
}

// Secrets lists the environment values that must never appear in a log line or an error.
func (e Env) Secrets() []string {
	out := append([]string(nil), e.LogRPCURLs...) // each address alone: a list as one secret would not match one address in a log line
	for _, v := range []string{e.BackupRPCURL, e.HeartbeatURL, e.AlertURL} {
		if v != "" {
			out = append(out, v)
		}
	}
	return out
}

// Missing names the optional variables that are not set, for one log line at start. It never holds a value.
func (e Env) Missing() []string {
	var out []string
	if e.HeartbeatURL == "" {
		out = append(out, HeartbeatURLVar)
	}
	if e.AlertURL == "" {
		out = append(out, AlertURLVar)
	}
	return out
}
