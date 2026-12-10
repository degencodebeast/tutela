package keeper

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common/hexutil"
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

// nonceNode is a stub node whose latest and pending counts the test sets.
func nonceNode(t *testing.T, latest, pending *uint64) *stubNode {
	n := scriptedNode(t)
	n.on("eth_getTransactionCount", func(p []json.RawMessage) any {
		var tag string
		_ = json.Unmarshal(p[1], &tag)
		if tag == "pending" {
			return hexutil.EncodeUint64(*pending)
		}
		return hexutil.EncodeUint64(*latest)
	})
	return n
}

func chainOn(t *testing.T, nodes ...*stubNode) *RealChain {
	t.Helper()
	var clients []*rpc.Client
	for _, n := range nodes {
		c, _ := rpc.Dial(n.srv.URL)
		clients = append(clients, c)
	}
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), clients, stubConfig(t), key)
	if err != nil {
		t.Fatal(err)
	}
	return chain
}

// The pin holds while the latest nonce is at or under the refused one, even when the pending count says more; it clears
// once the latest nonce passes it, and the next send uses the pending count again.
func TestPin_holdsWhileTheLatestNonceIsAtOrUnderIt_thenClears(t *testing.T) {
	latest, pending := uint64(7), uint64(7)
	n := nonceNode(t, &latest, &pending)
	refuse := true
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any {
		if refuse {
			return rpcFail{-32000, "transaction underpriced"}
		}
		return "0x" + strings.Repeat("ab", 32)
	})
	chain := chainOn(t, n)
	ctx := context.Background()
	if _, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err == nil {
		t.Fatal("the refusal was not returned")
	}
	refuse = false
	pending = 8 // another backend holds the refused transaction
	if s, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err != nil || s.Nonce != 7 {
		t.Fatalf("nonce %d err %v: want the pinned nonce 7 while the latest nonce is 7", s.Nonce, err)
	}
	latest, pending = 8, 9 // nonce 7 mined; another transaction waits at 8
	if s, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err != nil || s.Nonce != 9 {
		t.Fatalf("nonce %d err %v: want the pending count 9 once the latest nonce passed the pin", s.Nonce, err)
	}
	latest, pending = 7, 7 // a backend that lags: the cleared pin does not come back
	if s, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err != nil || s.Nonce != 7 {
		t.Fatalf("nonce %d err %v: want the pending count 7", s.Nonce, err)
	}
}

// The main node refuses with a clear text and the backup is tried in the same send: the backup stays at the refused nonce
// although the shared pending count says one more.
func TestPin_aClearRefusalOnTheMainNode_theBackupSendsAtTheSameNonce(t *testing.T) {
	latest, pending := uint64(7), uint64(7)
	first, backup := nonceNode(t, &latest, &pending), nonceNode(t, &latest, &pending)
	first.on("eth_sendRawTransaction", func([]json.RawMessage) any {
		pending = 8 // the refused transaction reached a pool behind the main node
		return rpcFail{-32000, "transaction underpriced"}
	})
	chain := chainOn(t, first, backup)
	s, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if err != nil || len(backup.raw) != 1 {
		t.Fatalf("err %v, backup holds %d transactions", err, len(backup.raw))
	}
	if got := decodeRaw(t, backup.raw[0]).Nonce(); got != 7 || s.Nonce != 7 {
		t.Errorf("the backup signed nonce %d (returned %d): want the refused nonce 7", got, s.Nonce)
	}
}

// "nonce too low" with no receipt for our hash proves the nonce is used by another transaction: it sets no pin, so a lagging
// latest count cannot hold the next send at a used nonce.
func TestPin_nonceTooLow_setsNoPin(t *testing.T) {
	latest, pending := uint64(7), uint64(7)
	n := nonceNode(t, &latest, &pending)
	tooLow := true
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any {
		if tooLow {
			return rpcFail{-32000, "nonce too low: next nonce 8, tx nonce 7"}
		}
		return "0x" + strings.Repeat("ab", 32)
	})
	chain := chainOn(t, n)
	ctx := context.Background()
	if _, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err == nil {
		t.Fatal("the refusal was not returned")
	}
	tooLow, pending = false, 8
	if s, err := chain.Send(ctx, addr(1), false, big.NewInt(1)); err != nil || s.Nonce != 8 {
		t.Fatalf("nonce %d err %v: want the pending count 8", s.Nonce, err)
	}
}

// Restart: the pin lives in memory. A new process on the same load-balanced provider reads latest 7 and pending 8 (the held
// protect) and cancels nonce 7 before any protect; one protect mines, at nonce 8.
func TestPin_aRestartAfterTheRefusal_cancelsTheHeldNonce_oneProtect(t *testing.T) {
	r := newRig(t)
	b := addr(1)
	r.f.under(b)
	head0 := r.f.head.Number + 1
	mineAt := head0 + 4
	n := lbNode(t, head0)
	guard := stubConfig(t).Guard
	protects := func() (out []uint64) {
		for _, tx := range n.mined {
			if tx.To() != nil && *tx.To() == guard {
				out = append(out, tx.Nonce())
			}
		}
		return out
	}
	r.f.onLoans = func() {
		n.mu.Lock()
		defer n.mu.Unlock()
		if len(protects()) > 0 {
			r.f.loans[b] = LoanRead{Borrower: b, Active: true, HasLoan: true, HealthFactor: big.NewInt(1.5e18), Trigger: big.NewInt(1.15e18), ReadOK: true}
		}
	}
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	start := func() {
		chain, err := NewChain(context.Background(), []*rpc.Client{client}, stubConfig(t), key)
		if err != nil {
			t.Fatal(err)
		}
		r.k = New(nodeChain{r.f, chain}, set, r.alerts, r.beats, func(format string, args ...any) { r.logs = append(r.logs, sprintf(format, args...)) })
	}
	start()
	for i := 0; i < 16; i++ {
		r.f.block(2)
		if i > 0 {
			lbBlock(n, mineAt)
		}
		if i == 1 {
			start() // a restart right after the refusal: the pin is gone
		}
		if err := r.k.Tick(context.Background()); err != nil {
			t.Fatalf("tick: %v", err)
		}
	}
	n.mu.Lock()
	defer n.mu.Unlock()
	logs := strings.Join(r.logs, "\n")
	if got := protects(); len(got) != 1 || got[0] != stubGuardNonce+1 {
		t.Errorf("protects mined at nonces %v: want one, at nonce %d; logs:\n%s", got, stubGuardNonce+1, logs)
	}
	if !strings.Contains(logs, "restart: a transaction is pending at nonce 7; sent a cancel") {
		t.Errorf("the restart did not cancel the held nonce 7; logs:\n%s", logs)
	}
	if r.k.busy() {
		t.Error("the keeper is still blocked")
	}
}
