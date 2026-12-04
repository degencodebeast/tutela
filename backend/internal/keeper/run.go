package keeper

import (
	"context"
	"errors"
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

// ErrStillInFlight is what RunOnce returns when its cycles ran out and a transaction still has no receipt.
var ErrStillInFlight = errors.New("a transaction is still in flight after the last cycle")

// RunOnce runs cycles until nothing is in flight, at most maxCycles, waiting `wait` between them. A send is mined by the next
// block, so the first cycle only sends and a later one reads the receipt. At the cap with a transaction still in flight it
// returns ErrStillInFlight: it never reports success for a protect that was not seen mined. A failed cycle returns its error.
func (k *Keeper) RunOnce(ctx context.Context, maxCycles int, wait time.Duration) error {
	for range maxCycles {
		if err := k.Tick(ctx); err != nil {
			return err
		}
		if k.Idle() {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-time.After(wait):
		}
	}
	return ErrStillInFlight
}
