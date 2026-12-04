package keeper

import (
	"context"
	"time"
)

// Run ticks every interval until ctx ends. A block is handled once, so a short interval costs one read of the head.
func (k *Keeper) Run(ctx context.Context, interval time.Duration) {
	t := time.NewTicker(interval)
	defer t.Stop()
	for {
		k.tickBounded(ctx) // failures are logged and counted inside Tick
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}

// tickBounded runs one cycle under the cycle bound, so no cycle can last for ever whatever the nodes do.
func (k *Keeper) tickBounded(ctx context.Context) {
	if k.set.CycleTimeout > 0 {
		var cancel context.CancelFunc
		ctx, cancel = context.WithTimeout(ctx, k.set.CycleTimeout)
		defer cancel()
	}
	_ = k.Tick(ctx)
}
