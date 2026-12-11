package nodeguard

import (
	"context"
	"errors"
	"fmt"
	"sync"
	"time"
)

// ErrNoSlot is the error of a call that waited its whole PaceWait for a request slot of its node. It names no address.
var ErrNoSlot = errors.New("rpc pacer: no free request slot in time, the node is busy")

// DefaultPaceWait is how long a call waits for a request slot when Options.PaceWait is not set.
const DefaultPaceWait = 3 * time.Second

// DefaultBurst is the number of requests a node's bucket holds when Options.Burst is not set.
const DefaultBurst = 5

// bucket is the outgoing pacer of one node: a token bucket with a queue. A fresh read (the 1.40 and pre-send checks) goes before a read that is not.
// Inside each of the two groups the order is first come, first served.
type bucket struct {
	mu     sync.Mutex
	rate   float64 // tokens a second
	burst  float64
	tokens float64
	last   time.Time
	fresh  []*waiter
	normal []*waiter
}

// waiter has a field so that each one has an address of its own (zero-size values may share one).
type waiter struct{ _ byte }

func newBucket(rate float64, burst int, now time.Time) *bucket {
	return &bucket{rate: rate, burst: float64(burst), tokens: float64(burst), last: now}
}

// refill adds the tokens of the time since the last call. The caller holds the lock.
func (b *bucket) refill(now time.Time) {
	if d := now.Sub(b.last); d > 0 {
		b.tokens = min(b.burst, b.tokens+d.Seconds()*b.rate)
		b.last = now
	}
}

func (b *bucket) head() *waiter {
	if len(b.fresh) > 0 {
		return b.fresh[0]
	}
	if len(b.normal) > 0 {
		return b.normal[0]
	}
	return nil
}

func (b *bucket) remove(w *waiter) {
	for _, q := range []*[]*waiter{&b.fresh, &b.normal} {
		for i, x := range *q {
			if x == w {
				*q = append((*q)[:i], (*q)[i+1:]...)
				return
			}
		}
	}
}

// tryTake takes a token at once when there is one and nobody is waiting; it never waits and never jumps the queue.
func (b *bucket) tryTake(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.refill(now)
	if b.head() == nil && b.tokens >= 1 {
		b.tokens--
		return true
	}
	return false
}

// hasRoom says whether a call would pass at once, without taking the token.
func (b *bucket) hasRoom(now time.Time) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.refill(now)
	return b.head() == nil && b.tokens >= 1
}

// take waits for a token: until the call is at the head of the queue and a token exists. It gives up with ErrNoSlot after maxWait, or with the context's error.
func (b *bucket) take(ctx context.Context, fresh bool, maxWait time.Duration, now func() time.Time, sleep func(context.Context, time.Duration) error) error {
	w := &waiter{}
	deadline := now().Add(maxWait)
	b.mu.Lock()
	if fresh {
		b.fresh = append(b.fresh, w)
	} else {
		b.normal = append(b.normal, w)
	}
	for {
		t := now()
		b.refill(t)
		if b.head() == w && b.tokens >= 1 {
			b.tokens--
			b.remove(w)
			b.mu.Unlock()
			return nil
		}
		left := deadline.Sub(t)
		if left <= 0 {
			b.remove(w)
			b.mu.Unlock()
			return ErrNoSlot
		}
		// The time to the next token when this call is next, else one token's time: the queue ahead moves by then.
		wait := time.Duration((1 - min(b.tokens, 1)) / b.rate * float64(time.Second))
		if b.head() != w || wait < time.Millisecond {
			wait = max(time.Duration(float64(time.Second)/b.rate), time.Millisecond)
		}
		b.mu.Unlock()
		err := sleep(ctx, min(wait, left))
		b.mu.Lock()
		if err != nil {
			b.remove(w)
			b.mu.Unlock()
			return fmt.Errorf("rpc pacer: %w", err)
		}
	}
}

// pace waits for a request slot of the node. It does nothing when the guard has no pacer.
func (g *guard) pace(ctx context.Context, node int) error {
	if g.buckets == nil {
		return nil
	}
	fresh, _ := ctx.Value(freshKey).(bool)
	return g.buckets[node].take(ctx, fresh, g.o.PaceWait, g.o.Now, g.o.Sleep)
}
