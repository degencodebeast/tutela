package keeper

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
)

// A send error is a refusal only when the node's answer proves the transaction was not taken. Every other answer may come
// after the node kept it: the signed hash and nonce come back as an UnconfirmedSend, so the keeper tracks it and never signs a
// second protect at the next nonce.

// realSend is the fake chain, except that Send goes through a RealChain on a stub node.
type realSend struct {
	*fakeChain
	real *RealChain
}

func (c realSend) Send(ctx context.Context, b common.Address, z bool, m *big.Int) (Sent, error) {
	return c.real.Send(ctx, b, z, m)
}

// The node keeps the transaction, then answers a JSON-RPC internal error. The keeper tracks one live protect and sends
// nothing at the next nonce.
func TestKeeper_theNodeKeepsTheSend_thenAnswersAnInternalError_oneLiveProtect_noSendAtTheNextNonce(t *testing.T) {
	chain, n := stubChain(t)
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32603, "internal error"} })
	r := newRig(t)
	r.f.under(addr(1))
	r.f.hold = true // the node holds it and has not mined it
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	r.k = New(realSend{r.f, chain}, set, r.alerts, r.beats, func(format string, args ...any) { r.logs = append(r.logs, sprintf(format, args...)) })
	r.ticks(6, 2)
	if len(n.raw) != 1 {
		var nonces []uint64
		for _, raw := range n.raw {
			nonces = append(nonces, decodeRaw(t, raw).Nonce())
		}
		t.Fatalf("the node got protects at nonces %v: want one live protect, at nonce %d", nonces, stubGuardNonce)
	}
	if !r.k.busy() {
		t.Error("the keeper does not track the kept transaction as in flight")
	}
}

// Answers that do not prove a refusal: each returns the signed hash and nonce as an UnconfirmedSend.
func TestSend_anAnswerThatIsNotAClearRefusal_isUnconfirmed_withTheSignedHashAndNonce(t *testing.T) {
	for _, answer := range []rpcFail{
		{-32603, "internal error"},
		{-32000, "already known"}, // the pool holds this exact transaction
		{-32000, "request timed out"},
		{-32005, "limit exceeded"},
		{-32000, "rejected: nonce too low"}, // not the node's own text at the start: not on the list
	} {
		t.Run(answer.msg, func(t *testing.T) {
			chain, n := stubChain(t)
			n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return answer })
			sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
			var u *UnconfirmedSend
			if !errors.As(err, &u) {
				t.Fatalf("err %v, want an UnconfirmedSend", err)
			}
			tx := decodeRaw(t, n.raw[0])
			if sent.Hash != tx.Hash() || sent.Nonce != tx.Nonce() || u.Sent.Hash != tx.Hash() || u.Sent.Nonce != stubGuardNonce {
				t.Errorf("returned hash %s nonce %d, the node got %s nonce %d", sent.Hash, sent.Nonce, tx.Hash(), tx.Nonce())
			}
		})
	}
}

// The clear refusals: the node checked the transaction and did not take it. Nothing is tracked.
func TestSend_aClearRefusal_isNotTracked(t *testing.T) {
	for _, answer := range []rpcFail{
		{-32000, "insufficient funds for gas * price + value: balance 0, tx cost 1, overshot 1"},
		{-32000, "Insufficient funds for gas * price + value"}, // the case of the text does not matter
		{-32000, "transaction underpriced: gas tip cap 1, minimum needed 2"},
		{-32000, "replacement transaction underpriced"},
		{-32000, "transaction gas price below minimum: gas tip cap 1, minimum needed 2"},
		{-32000, "intrinsic gas too low: gas 1, minimum needed 21000"},
		{-32000, "max fee per gas less than block base fee: maxFeePerGas: 1, baseFee: 2"},
		{-32000, "nonce too low: next nonce 8, tx nonce 7"}, // and no receipt for the hash
	} {
		t.Run(answer.msg, func(t *testing.T) {
			chain, n := stubChain(t)
			n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return answer })
			sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
			var u *UnconfirmedSend
			if err == nil || errors.As(err, &u) || sent.Hash != (common.Hash{}) {
				t.Errorf("sent %+v err %v: a clear refusal must not be tracked", sent, err)
			}
		})
	}
}

// "nonce too low" and the node has a receipt for the very hash that was signed: it is ours and it is mined. It is tracked
// (its receipt is read next), not refused.
func TestSend_nonceTooLow_andTheHashIsMined_isTracked_notRefused(t *testing.T) {
	chain, n := stubChain(t)
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32000, "nonce too low: next nonce 8, tx nonce 7"} })
	n.on("eth_getTransactionReceipt", func(p []json.RawMessage) any {
		var h common.Hash
		_ = json.Unmarshal(p[0], &h)
		if len(n.raw) == 0 || h != decodeRaw(t, n.raw[0]).Hash() {
			return nil
		}
		return &types.Receipt{Type: types.DynamicFeeTxType, Status: types.ReceiptStatusSuccessful, TxHash: h, Logs: []*types.Log{},
			BlockNumber: big.NewInt(99), BlockHash: common.HexToHash("0x99"), GasUsed: 21_000, CumulativeGasUsed: 21_000}
	})
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if err != nil && !errors.As(err, &u) {
		t.Fatalf("err %v: our mined transaction was taken as a refusal", err)
	}
	if tx := decodeRaw(t, n.raw[0]); sent.Hash != tx.Hash() || sent.Nonce != stubGuardNonce {
		t.Errorf("returned hash %s nonce %d, want the mined %s at nonce %d", sent.Hash, sent.Nonce, tx.Hash(), stubGuardNonce)
	}
}

// "nonce too low" and the receipt cannot be read: the hash may be ours and mined, so it is tracked, never refused.
func TestSend_nonceTooLow_andTheReceiptIsUnreadable_isUnconfirmed(t *testing.T) {
	chain, n := stubChain(t)
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32000, "nonce too low"} })
	n.on("eth_getTransactionReceipt", func([]json.RawMessage) any { return rpcFail{-32603, "internal error"} })
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if !errors.As(err, &u) || sent.Hash != decodeRaw(t, n.raw[0]).Hash() {
		t.Fatalf("sent %s err %v, want an UnconfirmedSend with the signed hash", sent.Hash, err)
	}
}

// Failover: an internal error on the main node after it kept the transaction must not lead to a send on the backup, which
// would read the shared pending count and sign a second protect at the next nonce.
func TestBackup_anInternalErrorOnTheFirstNode_isNotSentAgainOnTheBackup(t *testing.T) {
	first, backup, chain := sharedPoolNodes(t)
	first.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32603, "internal error"} })
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if !errors.As(err, &u) {
		t.Fatalf("err %v, want an UnconfirmedSend", err)
	}
	if len(first.raw) != 1 || len(backup.raw) != 0 {
		t.Fatalf("first node %d transactions, backup %d: want only the first node's", len(first.raw), len(backup.raw))
	}
	if sent.Hash != decodeRaw(t, first.raw[0]).Hash() || sent.Nonce != stubGuardNonce {
		t.Errorf("returned %s nonce %d, want the first node's transaction", sent.Hash, sent.Nonce)
	}
}

// "max fee per gas less than block base fee" is a clear refusal with no lookup, even from a node that holds the transaction or
// cannot say: the next send plans fresh fees at the SAME nonce (the pin), so a node that kept it costs a replacement, never a
// protect at the next nonce.
func TestSend_feeCapUnderTheBaseFee_isARefusal_evenIfTheNodeHoldsTheHash_theNextSendKeepsTheNonce(t *testing.T) {
	for _, c := range []struct {
		name   string
		lookup func(n *stubNode) func([]json.RawMessage) any
	}{
		{"holds it", func(n *stubNode) func([]json.RawMessage) any {
			return func([]json.RawMessage) any { return json.RawMessage(mustJSON(t, decodeRaw(t, n.raw[0]))) }
		}},
		{"cannot say", func(*stubNode) func([]json.RawMessage) any {
			return func([]json.RawMessage) any { return rpcFail{-32603, "internal error"} }
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			latest, pending := uint64(stubGuardNonce), uint64(stubGuardNonce)
			n := nonceNode(t, &latest, &pending)
			refuse := true
			n.on("eth_sendRawTransaction", func([]json.RawMessage) any {
				if refuse {
					pending++ // the node kept it
					return rpcFail{-32000, "max fee per gas less than block base fee: maxFeePerGas: 1, baseFee: 2"}
				}
				return "0x" + strings.Repeat("ab", 32)
			})
			n.on("eth_getTransactionByHash", c.lookup(n))
			chain := chainOn(t, n)
			sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
			var u *UnconfirmedSend
			if err == nil || errors.As(err, &u) || sent.Hash != (common.Hash{}) {
				t.Fatalf("sent %+v err %v: want a clear refusal, nothing tracked", sent, err)
			}
			refuse = false
			if s, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1)); err != nil || s.Nonce != stubGuardNonce {
				t.Fatalf("next send nonce %d err %v: want the refused nonce %d, not the pending count %d", s.Nonce, err, stubGuardNonce, pending)
			}
		})
	}
}

func mustJSON(t *testing.T, v any) []byte {
	t.Helper()
	b, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return b
}
