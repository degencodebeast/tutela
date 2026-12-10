package keeper

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"
)

// lbNode is a load-balanced provider: one backend answers the first send with a clear refusal ("transaction underpriced")
// while another backend took the transaction into its pool. The pending count comes from the backend that holds it; every
// lookup by hash hits a backend without it. lbBlock mines nothing before block mineAt (a busy chain); then the pooled transaction
// at the account's nonce mines, one per block.
func lbNode(t *testing.T, head0 uint64) *spikeNode {
	n := newSpikeNode(t, head0, []int64{5e6})
	take := n.answers["eth_sendRawTransaction"]
	first := true
	n.on("eth_sendRawTransaction", func(p []json.RawMessage) any {
		out := take(p)
		if first {
			first = false
			if _, refused := out.(rpcFail); !refused {
				return rpcFail{-32000, "transaction underpriced"} // the answer of the backend that did not take it
			}
		}
		return out
	})
	n.value("eth_getTransactionByHash", nil) // the lookup hits a backend without the transaction
	return n
}

// lbBlock moves the node one block; from mineAt on, the pooled transaction at the account's nonce mines.
func lbBlock(n *spikeNode, mineAt uint64) {
	if n.head+1 < mineAt {
		n.mu.Lock()
		n.head++
		n.mu.Unlock()
		return
	}
	n.block()
}

// A load-balanced provider: one backend refuses the protect at nonce 7 with a clear text while another backend holds it. The
// next cycle must not send a protect at nonce 8 beside it: every protect goes out at nonce 7, and one protect mines.
func TestPin_aClearRefusalFromOneBackend_whileAnotherHoldsTheTransaction_oneProtect_atTheRefusedNonce(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	head0 := r.f.head.Number + 1
	mineAt := head0 + 4
	n := lbNode(t, head0)
	r.f.onLoans = func() { // a mined protect lifts the loan over its trigger
		n.mu.Lock()
		defer n.mu.Unlock()
		if len(n.mined) > 0 {
			r.f.loans[b] = LoanRead{Borrower: b, Active: true, HasLoan: true, HealthFactor: big.NewInt(1.5e18), Trigger: big.NewInt(1.15e18), ReadOK: true}
		}
	}
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{client}, stubConfig(t), key)
	if err != nil {
		t.Fatal(err)
	}
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	r.k = New(nodeChain{r.f, chain}, set, r.alerts, r.beats, func(format string, args ...any) { r.logs = append(r.logs, sprintf(format, args...)) })
	for i := 0; i < 16; i++ {
		r.f.block(2)
		if i > 0 {
			lbBlock(n, mineAt)
		}
		if err := r.k.Tick(context.Background()); err != nil {
			t.Fatalf("tick: %v", err)
		}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	var nonces []uint64
	for _, raw := range n.raw {
		nonces = append(nonces, decodeRaw(t, raw).Nonce())
	}
	var minedNonces []uint64
	for _, tx := range n.mined {
		minedNonces = append(minedNonces, tx.Nonce())
	}
	if len(n.mined) != 1 {
		t.Errorf("protects mined at nonces %v: want one, at nonce %d", minedNonces, stubGuardNonce)
	}
	for _, nonce := range nonces {
		if nonce != stubGuardNonce {
			t.Errorf("sends at nonces %v: every send must be at nonce %d; logs:\n%s", nonces, stubGuardNonce, strings.Join(r.logs, "\n"))
			break
		}
	}
}
