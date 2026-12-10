package keeper

import (
	"context"
	"math/big"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// ctxChain is the fake chain with a real node's context behaviour: a call after the cycle deadline fails.
type ctxChain struct{ *fakeChain }

func (c ctxChain) Simulate(ctx context.Context, b common.Address, z bool, m *big.Int) (loan.SimResult, error) {
	if err := ctx.Err(); err != nil {
		return loan.SimResult{}, err
	}
	time.Sleep(10 * time.Millisecond)
	return c.fakeChain.Simulate(ctx, b, z, m)
}
func (c ctxChain) Preview(ctx context.Context, b common.Address, z bool, m *big.Int) (Plan, loan.SimResult, error) {
	if err := ctx.Err(); err != nil {
		return Plan{}, loan.SimResult{}, err
	}
	return c.fakeChain.Preview(ctx, b, z, m)
}
func (c ctxChain) Send(ctx context.Context, b common.Address, z bool, m *big.Int) (Sent, error) {
	if err := ctx.Err(); err != nil {
		return Sent{}, err
	}
	return c.fakeChain.Send(ctx, b, z, m)
}

// One cycle must always send when a sendable loan exists: sizing every loan with a long search must not use up the cycle
// before the send. Six loans on the cut path in one cycle, every simulation 10 ms, a cycle bound of 400 ms.
func TestCycle_manyCutPathLoans_oneCycleBound_stillSendsOne(t *testing.T) {
	f := newFake()
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	var logs []string
	k := New(ctxChain{f}, set, &recAlerts{}, &recBeats{}, func(format string, args ...any) { logs = append(logs, sprintf(format, args...)) })
	for i := byte(0); i < 6; i++ {
		f.under(addr(60 + i))
	}
	f.simulate = func(_ common.Address, _ bool, max *big.Int) loan.SimResult {
		if max.Cmp(usdc(300)) > 0 {
			return refuse("Oversell", "Oversell(stockIn=1, maxStockIn=0)")
		}
		return loan.SimResult{OK: true}
	}
	for cycle := 0; cycle < 3; cycle++ {
		f.block(2)
		ctx, cancel := context.WithTimeout(context.Background(), 400*time.Millisecond)
		t0 := time.Now()
		_ = k.Tick(ctx)
		cancel()
		t.Logf("cycle %d: %v, sims so far %d, sent %d", cycle, time.Since(t0).Round(time.Millisecond), len(f.sims), len(f.sent))
		if len(f.sent) > 0 {
			return
		}
	}
	t.Fatalf("no protect sent in 3 cycles: every cycle ran out its bound in the searches before the one send")
}
