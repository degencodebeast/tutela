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
		_ = k.Tick(ctx) // failures are logged and counted inside Tick
		select {
		case <-ctx.Done():
			return
		case <-t.C:
		}
	}
}
