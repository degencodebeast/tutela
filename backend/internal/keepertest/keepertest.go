// Package keepertest builds the real keeper on a local Anvil fork for tests: a fresh random key written to a 0400 temp
// file, an account funded with anvil_setBalance, and the real chain and keeper. No key is written in any source file.
package keepertest

import (
	"context"
	"fmt"
	"path/filepath"
	"testing"
	"time"
	"tutela/backend/internal/forktest"

	"github.com/ethereum/go-ethereum/common"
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
	chain, err := keeper.NewChain(ctx, []*rpc.Client{client}, cfg, key)
	if err != nil {
		return nil, err
	}
	logs := &Log{}
	return &Rig{Chain: chain, Keeper: keeper.New(chain, set, alerts, beat, logs.Printf), Address: addr, KeyFile: path, Logs: logs}, nil
}

// ForkCallTimeout is the deadline of each request the fork rig's keeper makes: the keeper's own mechanism (DialClient), with
// a value for a fork whose reads of cold state can be slow.
const ForkCallTimeout = 30 * time.Second

// DialFork dials the fork with the keeper's per-request deadline, as the keeper's main path does.
func DialFork(ctx context.Context) (*rpc.Client, error) {
	url, err := forktest.ForkRPC()
	if err != nil {
		return nil, err
	}
	return keeper.DialClient(ctx, url, ForkCallTimeout)
}

// New is Build for a test, on a client of its own with a deadline on each request (keeper.DialClient).
func New(t *testing.T, _ *rpc.Client, cfg config.Config) *Rig {
	t.Helper()
	kc, err := DialFork(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(kc.Close)
	return NewWith(t, kc, cfg)
}

// NewWith is Build for a test on the given client (for example one behind a counting proxy).
func NewWith(t *testing.T, client *rpc.Client, cfg config.Config) *Rig {
	t.Helper()
	set := keeper.DefaultSettings()
	set.HeartbeatEvery = 0
	set.Debug = true
	// The fork scenarios count a few mined blocks, by hand: they keep the old wait of 10 blocks, and a drop after two looks. The
	// production defaults (100 blocks, 10 s of block time) are for a chain that makes a block every 0.2 s.
	set.WaitBlocks, set.DropAfter = 10, 0
	set.RuleOffLooks, set.RuleOffAfter = 1, 0 // a rule that reads off moves the loan to idle at the first look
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
	chain, err := keeper.NewChain(ctx, []*rpc.Client{client}, cfg, key)
	if err != nil {
		return nil, err
	}
	set := keeper.DefaultSettings()
	set.HeartbeatEvery = 0
	set.Debug = true
	// The fork scenarios count a few mined blocks, by hand: they keep the old wait of 10 blocks, and a drop after two looks. The
	// production defaults (100 blocks, 10 s of block time) are for a chain that makes a block every 0.2 s.
	set.WaitBlocks, set.DropAfter = 10, 0
	set.RuleOffLooks, set.RuleOffAfter = 1, 0 // a rule that reads off moves the loan to idle at the first look
	logs := &Log{}
	return &Rig{Chain: chain, Keeper: keeper.New(chain, set, nil, nil, logs.Printf), Address: prev.Address, KeyFile: prev.KeyFile, Logs: logs}, nil
}

// TickUntil runs keeper cycles until the loan has the wanted status, at most tries cycles with a short wait between them. A
// send is mined by the next block, so the cycle after it is the one that reads the receipt.
func (r *Rig) TickUntil(ctx context.Context, b common.Address, want keeper.Kind, tries int) error {
	for range tries {
		if err := r.Keeper.Tick(ctx); err != nil {
			return err
		}
		if r.Keeper.Status(b).Kind == want {
			return nil
		}
		time.Sleep(700 * time.Millisecond)
	}
	return fmt.Errorf("the loan is %q after %d cycles, want %q", r.Keeper.Status(b).Kind, tries, want)
}
