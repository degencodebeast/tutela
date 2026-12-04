// Package keepertest builds the real keeper on a local Anvil fork for tests: a fresh random key written to a 0400 temp
// file, an account funded with anvil_setBalance, and the real chain and keeper. No key is written in any source file.
package keepertest

import (
	"context"
	"math/big"
	"path/filepath"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/keeper"
)

// ForkMaxCostWei is the cost cap of a keeper on the fork: 2e16 wei. Anvil suggests a priority fee of 1 gwei, about 1,000 times
// Base's, so with the default cap (3e14 wei, about $0.50) the first send is refused on the fork (the cap doing its job).
var ForkMaxCostWei = big.NewInt(2e16)

// Rig is a real keeper on the fork.
type Rig struct {
	Chain   *keeper.RealChain
	Keeper  *keeper.Keeper
	Address common.Address
	KeyFile string
	Logs    *Log
}

// Build makes the rig. It refuses a node that is not Anvil.
func Build(ctx context.Context, client *rpc.Client, cfg config.Config, dir string, set keeper.Settings, alerts keeper.Alerter, beat keeper.Heartbeater) (*Rig, error) {
	if err := fork.RequireAnvil(ctx, client); err != nil {
		return nil, err
	}
	path := filepath.Join(dir, "keeper.key")
	addr, err := fork.WriteKeyFile(path)
	if err != nil {
		return nil, err
	}
	if err := fork.FundAccount(ctx, client, cfg, addr); err != nil {
		return nil, err
	}
	key, err := keeper.LoadKey(path)
	if err != nil {
		return nil, err
	}
	chain, err := keeper.NewChain(ctx, []*rpc.Client{client}, cfg, key, keeper.DefaultGasLimit)
	if err != nil {
		return nil, err
	}
	chain.SetMaxCostWei(ForkMaxCostWei)
	logs := &Log{}
	return &Rig{Chain: chain, Keeper: keeper.New(chain, set, alerts, beat, logs.Printf), Address: addr, KeyFile: path, Logs: logs}, nil
}

// New is Build for a test.
func New(t *testing.T, client *rpc.Client, cfg config.Config) *Rig {
	t.Helper()
	set := keeper.DefaultSettings()
	set.HeartbeatEvery = 0
	r, err := Build(context.Background(), client, cfg, t.TempDir(), set, nil, nil)
	if err != nil {
		t.Fatalf("keeper rig: %v", err)
	}
	return r
}

// Reuse makes a new keeper on the same account and key file as an earlier rig: a restarted process. Fork only.
func Reuse(ctx context.Context, client *rpc.Client, cfg config.Config, prev *Rig) (*Rig, error) {
	if err := fork.RequireAnvil(ctx, client); err != nil {
		return nil, err
	}
	key, err := keeper.LoadKey(prev.KeyFile)
	if err != nil {
		return nil, err
	}
	chain, err := keeper.NewChain(ctx, []*rpc.Client{client}, cfg, key, keeper.DefaultGasLimit)
	if err != nil {
		return nil, err
	}
	chain.SetMaxCostWei(ForkMaxCostWei)
	set := keeper.DefaultSettings()
	set.HeartbeatEvery = 0
	logs := &Log{}
	return &Rig{Chain: chain, Keeper: keeper.New(chain, set, nil, nil, logs.Printf), Address: prev.Address, KeyFile: prev.KeyFile, Logs: logs}, nil
}
