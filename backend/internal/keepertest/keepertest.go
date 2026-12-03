// Package keepertest builds the real keeper on a local Anvil fork for tests: a fresh random key written to a 0400 temp
// file, an account funded with anvil_setBalance, and the real chain and keeper. No key is written in any source file.
package keepertest

import (
	"context"
	"errors"
	"math/big"
	"os"
	"path/filepath"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/keeper"
)

// Rig is a real keeper on the fork.
type Rig struct {
	Chain   *keeper.RealChain
	Keeper  *keeper.Keeper
	Address common.Address
	KeyFile string
	Logs    *Log
}

// WriteKeyFile makes a fresh random key, writes it to a 0400 file in dir, and returns the path and the address.
func WriteKeyFile(dir string) (string, common.Address, error) {
	key, err := crypto.GenerateKey()
	if err != nil {
		return "", common.Address{}, err
	}
	path := filepath.Join(dir, "keeper.key")
	if err := os.WriteFile(path, []byte(common.Bytes2Hex(crypto.FromECDSA(key))+"\n"), 0o600); err != nil {
		return "", common.Address{}, err
	}
	if err := os.Chmod(path, 0o400); err != nil {
		return "", common.Address{}, err
	}
	return path, crypto.PubkeyToAddress(key.PublicKey), nil
}

// Build makes the rig. It refuses a node that is not Anvil.
func Build(ctx context.Context, client *rpc.Client, cfg config.Config, dir string, set keeper.Settings, alerts keeper.Alerter, beat keeper.Heartbeater) (*Rig, error) {
	if err := fork.RequireAnvil(ctx, client); err != nil {
		return nil, err
	}
	path, addr, err := WriteKeyFile(dir)
	if err != nil {
		return nil, err
	}
	if err := client.CallContext(ctx, nil, "anvil_setBalance", addr, hexutil.EncodeBig(new(big.Int).Mul(big.NewInt(10), big.NewInt(1e18)))); err != nil {
		return nil, errors.New("cannot fund the test keeper")
	}
	key, err := keeper.LoadKey(path)
	if err != nil {
		return nil, err
	}
	chain, err := keeper.NewChain(ctx, []*rpc.Client{client}, cfg, key, keeper.DefaultGasLimit)
	if err != nil {
		return nil, err
	}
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
