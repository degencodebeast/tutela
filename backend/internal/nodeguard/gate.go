package nodeguard

import (
	"errors"
	"sync"
)

// ErrNodeNotChecked is the error of a read when no node has passed its own chain checks.
var ErrNodeNotChecked = errors.New("rpc node: no node has passed its chain check")

// Gate says which nodes of the list may serve reads: only a node that has passed its OWN chain checks (the chain id, the fork or live-chain check). All nodes of
// a new gate are closed. A closed node is never asked for a read and is never the choice of a read, so a node that was down at the start, or is on a wrong chain,
// serves nothing until its check passes.
type Gate struct {
	mu   sync.Mutex
	open []bool
}

// NewGate makes a gate for n nodes, all closed.
func NewGate(n int) *Gate { return &Gate{open: make([]bool, n)} }

// Open lets node i serve reads (its checks passed). Close holds it out again.
func (g *Gate) Open(i int)  { g.set(i, true) }
func (g *Gate) Close(i int) { g.set(i, false) }

func (g *Gate) set(i int, v bool) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if i >= 0 && i < len(g.open) {
		g.open[i] = v
	}
}

// IsOpen says whether node i may serve reads. A nil gate has every node open.
func (g *Gate) IsOpen(i int) bool {
	if g == nil {
		return true
	}
	g.mu.Lock()
	defer g.mu.Unlock()
	return i >= 0 && i < len(g.open) && g.open[i]
}
