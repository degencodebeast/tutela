package nodeguard_test

import (
	"context"
	"sync"
	"testing"
	"time"

	"tutela/backend/internal/nodeguard"
)

// A node whose gate is closed (it has not passed its own chain checks) serves no read, whatever its place in the list; the reads go to the next node. When the
// gate opens it is the first choice again.
func TestGate_aClosedNodeServesNoRead_anOpenedOneIsTheFirstChoiceAgain(t *testing.T) {
	var mu sync.Mutex
	var hosts []string
	node := &hostNode{host: func(h string) (int, string) {
		mu.Lock()
		hosts = append(hosts, h)
		mu.Unlock()
		return 200, okBody
	}}
	gate := nodeguard.NewGate(2)
	gate.Open(1) // node B has passed; node A has not
	rt := nodeguard.New(node, nodeguard.Options{Nodes: nodesAB(), Gate: gate})
	for i := 1; i <= 3; i++ {
		if status, body := doCtx(t, rt, nodeguard.WithSession(context.Background()), call(i, userSel, "0x0"+itoa(i))); status != 200 {
			t.Fatalf("read %d: %d %s", i, status, body)
		}
	}
	mu.Lock()
	for _, h := range hosts {
		if h != "node-b.invalid" {
			t.Fatalf("a node that has not passed its checks was asked: %v", hosts)
		}
	}
	hosts = nil
	mu.Unlock()
	gate.Open(0)
	doCtx(t, rt, nodeguard.WithSession(context.Background()), call(9, userSel, "0x09"))
	mu.Lock()
	defer mu.Unlock()
	if len(hosts) == 0 || hosts[0] != "node-a.invalid" {
		t.Fatalf("after its check passed node A is the first choice again: %v", hosts)
	}
}

// No node has passed: a read fails at once with a clear error and reaches no node. A read with no session fails the same way.
func TestGate_noNodeHasPassed_aReadFailsAtOnce_withAClearError(t *testing.T) {
	var asked int
	var mu sync.Mutex
	node := &hostNode{host: func(string) (int, string) { mu.Lock(); asked++; mu.Unlock(); return 200, okBody }}
	rt := nodeguard.New(node, nodeguard.Options{Nodes: nodesAB(), Gate: nodeguard.NewGate(2)})
	for _, ctx := range []context.Context{context.Background(), nodeguard.WithSession(context.Background())} {
		start := time.Now()
		status, body := doCtx(t, rt, ctx, call(1, userSel, "0x01"))
		if status == 200 || time.Since(start) > time.Second {
			t.Fatalf("status %d after %s: want a quick failure", status, time.Since(start))
		}
		if body == "" {
			t.Fatal("the error must say why")
		}
	}
	mu.Lock()
	defer mu.Unlock()
	if asked != 0 {
		t.Fatalf("%d calls reached a node that had not passed its check", asked)
	}
}
