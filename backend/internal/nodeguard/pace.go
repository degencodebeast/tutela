package nodeguard

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"sync"
	"time"
)

// ErrNoSlot is the error of a call that waited its whole PaceWait for a request slot of its node. It names no address.
var ErrNoSlot = errors.New("rpc pacer: no free request slot in time, the node is busy")

// DefaultPaceWait is how long a call waits for a request slot when Options.PaceWait is not set.
const DefaultPaceWait = 3 * time.Second

// DefaultRPS is the rate of a node that has none set.
const DefaultRPS = 8

// DefaultBurst is the number of requests a node's bucket holds when Options.Burst is not set.
const DefaultBurst = 4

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

// eta is the time a call that joins the queue now would wait for its token, in seconds, with the queue as it is.
func (b *bucket) eta(now time.Time) float64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.refill(now)
	ahead := float64(len(b.fresh) + len(b.normal))
	return max(0, ahead+1-b.tokens) / b.rate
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

// Registry holds the one bucket of each node address, so that every client of the same address (the guard, the log index, any other reader of the server) is
// paced together. A bucket is made at the first use of its address, at the rate then asked for; later uses of the address share it whatever rate they name.
type Registry struct {
	mu      sync.Mutex
	burst   int
	wait    time.Duration
	buckets map[string]*bucket
	now     func() time.Time
	sleep   func(context.Context, time.Duration) error
}

// NewRegistry makes a registry whose buckets hold burst requests (DefaultBurst when 0) and whose Transport waits up to wait for a slot (DefaultPaceWait when 0).
func NewRegistry(burst int, wait time.Duration) *Registry {
	if burst <= 0 {
		burst = DefaultBurst
	}
	if wait <= 0 {
		wait = DefaultPaceWait
	}
	return &Registry{burst: burst, wait: wait, buckets: map[string]*bucket{}, now: time.Now, sleep: realSleep}
}

func realSleep(ctx context.Context, d time.Duration) error {
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// bucketFor is the bucket of an address; u nil is the one unnamed node.
func (r *Registry) bucketFor(u *url.URL, rps float64) *bucket {
	key := ""
	if u != nil {
		key = u.String()
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	b := r.buckets[key]
	if b == nil {
		b = newBucket(rps, r.burst, r.now())
		r.buckets[key] = b
	}
	return b
}

// Transport paces the requests of another client of the node at u through the bucket of that address, then sends them with next. rps is the rate of the
// bucket when no other client of the address made it first.
func (r *Registry) Transport(next http.RoundTripper, u *url.URL, rps float64) http.RoundTripper {
	return &pacedTransport{next: next, b: r.bucketFor(u, rps), r: r}
}

type pacedTransport struct {
	next http.RoundTripper
	b    *bucket
	r    *Registry
}

func (t *pacedTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	if err := t.b.take(req.Context(), false, t.r.wait, t.r.now, t.r.sleep); err != nil {
		return nil, err
	}
	return t.next.RoundTrip(req)
}
