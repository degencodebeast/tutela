package keeper

import (
	"context"
	"encoding/json"
	"fmt"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"
)

// spikeNode is a stub node with a base fee per block and a pool. A send whose fee cap is under the NEXT block's base fee is
// refused with "max fee per gas less than block base fee" (the node checks the fee cap on entry); a taken transaction mines
// in the first block whose base fee its fee cap covers.
type spikeNode struct {
	*stubNode
	t        *testing.T
	head     uint64
	baseFees []int64 // the base fee of block head0+i; the last one stays
	head0    uint64
	latest   uint64 // the account's mined count
	pool     map[uint64]*types.Transaction
	mined    map[common.Hash]*types.Transaction
	accepted []*types.Transaction
}

func (s *spikeNode) baseFee(block uint64) *big.Int {
	i := int(block - s.head0)
	if i >= len(s.baseFees) {
		i = len(s.baseFees) - 1
	}
	return big.NewInt(s.baseFees[i])
}

func newSpikeNode(t *testing.T, head0 uint64, baseFees []int64) *spikeNode {
	s := &spikeNode{stubNode: scriptedNode(t), t: t, head: head0, head0: head0, baseFees: baseFees, latest: stubGuardNonce,
		pool: map[uint64]*types.Transaction{}, mined: map[common.Hash]*types.Transaction{}}
	zero32 := "0x" + strings.Repeat("00", 32)
	s.on("eth_getBlockByNumber", func([]json.RawMessage) any {
		return map[string]any{
			"number": hexutil.EncodeUint64(s.head), "hash": zero32, "parentHash": zero32, "timestamp": "0x1000",
			"baseFeePerGas": hexutil.EncodeBig(s.baseFee(s.head)), "gasLimit": "0x1c9c380", "gasUsed": "0x0",
			"miner": "0x" + strings.Repeat("00", 20), "stateRoot": zero32, "transactionsRoot": zero32, "receiptsRoot": zero32,
			"logsBloom": "0x" + strings.Repeat("00", 256), "difficulty": "0x0", "extraData": "0x", "sha3Uncles": zero32,
			"nonce": "0x0000000000000000", "mixHash": zero32,
		}
	})
	s.on("eth_getTransactionCount", func(p []json.RawMessage) any {
		var tag string
		_ = json.Unmarshal(p[1], &tag)
		if tag == "pending" {
			return hexutil.EncodeUint64(s.latest + uint64(len(s.pool)))
		}
		return hexutil.EncodeUint64(s.latest)
	})
	s.on("eth_sendRawTransaction", func(p []json.RawMessage) any {
		tx := decodeRaw(t, s.raw[len(s.raw)-1])
		next := s.baseFee(s.head + 1)
		switch {
		case tx.Nonce() < s.latest:
			return rpcFail{-32000, fmt.Sprintf("nonce too low: next nonce %d, tx nonce %d", s.latest, tx.Nonce())}
		case tx.GasFeeCap().Cmp(next) < 0:
			return rpcFail{-32000, fmt.Sprintf("max fee per gas less than block base fee: maxFeePerGas: %s, baseFee: %s", tx.GasFeeCap(), next)}
		}
		if old := s.pool[tx.Nonce()]; old != nil && (tx.GasFeeCap().Cmp(bump(old.GasFeeCap())) < 0 || tx.GasTipCap().Cmp(bump(old.GasTipCap())) < 0) {
			return rpcFail{-32000, "replacement transaction underpriced"}
		}
		s.pool[tx.Nonce()] = tx
		s.accepted = append(s.accepted, tx)
		return tx.Hash()
	})
	s.on("eth_getTransactionReceipt", func(p []json.RawMessage) any {
		var h common.Hash
		_ = json.Unmarshal(p[0], &h)
		if s.mined[h] == nil {
			return nil
		}
		return &types.Receipt{Type: types.DynamicFeeTxType, Status: types.ReceiptStatusSuccessful, TxHash: h, Logs: []*types.Log{},
			BlockNumber: big.NewInt(int64(s.head)), BlockHash: common.HexToHash("0x99"), GasUsed: 21_000, CumulativeGasUsed: 21_000}
	})
	s.on("eth_getTransactionByHash", func(p []json.RawMessage) any {
		var h common.Hash
		_ = json.Unmarshal(p[0], &h)
		for _, tx := range s.pool {
			if tx.Hash() == h {
				raw, _ := json.Marshal(tx)
				return json.RawMessage(raw)
			}
		}
		if tx := s.mined[h]; tx != nil {
			raw, _ := json.Marshal(tx)
			return json.RawMessage(raw)
		}
		return nil
	})
	return s
}

// block moves the node to the next block and mines the pooled transaction at the account's nonce if its fee cap covers
// the block's base fee.
func (s *spikeNode) block() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.head++
	if tx := s.pool[s.latest]; tx != nil && tx.GasFeeCap().Cmp(s.baseFee(s.head)) >= 0 {
		s.mined[tx.Hash()] = tx
		delete(s.pool, s.latest)
		s.latest++
	}
}

// nodeChain is the fake chain for the reads of loans, and a RealChain on the spike node for every send and every read of
// a sent transaction.
type nodeChain struct {
	*fakeChain
	real *RealChain
}

func (c nodeChain) Send(ctx context.Context, b common.Address, z bool, m *big.Int) (Sent, error) {
	return c.real.Send(ctx, b, z, m)
}
func (c nodeChain) Replace(ctx context.Context, prev Sent, b common.Address, z bool, m *big.Int) (Sent, error) {
	return c.real.Replace(ctx, prev, b, z, m)
}
func (c nodeChain) Cancel(ctx context.Context, prev Sent) (Sent, error) {
	return c.real.Cancel(ctx, prev)
}
func (c nodeChain) CancelNonce(ctx context.Context, n uint64, a int) (Sent, error) {
	return c.real.CancelNonce(ctx, n, a)
}
func (c nodeChain) Receipt(ctx context.Context, h common.Hash) (*Receipt, error) {
	return c.real.Receipt(ctx, h)
}
func (c nodeChain) Known(ctx context.Context, h common.Hash) (bool, error) {
	return c.real.Known(ctx, h)
}
func (c nodeChain) Nonces(ctx context.Context) (uint64, uint64, error) { return c.real.Nonces(ctx) }

// A base fee spike while a loan needs its protect. The first send is refused by the node ("max fee per gas less than block
// base fee"): the base fee jumped after the keeper read it. The protect must still land at the SAME nonce, inside the cost
// cap, with a fee cap above the base fee of its block, and the keeper must not end stuck (blocked until a restart).
// The stub's protect gas is 2,400,000 (2,000,000 simulated + 20%) and its L1 fee 1e9 wei, so the default cost cap of
// 3e14 wei allows a fee cap up to about 1.25e8 wei: every base fee below stays under it.
func TestSpike_theNodeRefusesAFeeCapUnderTheBaseFee_theProtectStillLands_atTheSameNonce_neverStuck(t *testing.T) {
	for _, c := range []struct {
		name     string
		baseFees []int64 // from the block of the first send
	}{
		{"one jump", []int64{5e6, 4e7}},
		{"rises for four blocks", []int64{5e6, 4e7, 9e7, 1.15e8, 1.2e8}},
		{"rises for six blocks then falls", []int64{5e6, 2e7, 4e7, 6e7, 8e7, 1e8, 1.2e8, 3e7}},
		// Over the cost cap for three blocks: nothing can be sent then (an alert that the protect cannot be sent is right),
		// and when the base fee falls back the protect must go out at the same nonce.
		{"passes the cost cap for three blocks, then falls", []int64{5e6, 1.1e8, 1.3e8, 1.4e8, 1.35e8, 5e7}},
	} {
		t.Run(c.name, func(t *testing.T) {
			r := newRig(t)
			b := addr(1)
			r.f.under(b)
			n := newSpikeNode(t, r.f.head.Number+1, c.baseFees) // the first tick moves the fake to this block
			client, _ := rpc.Dial(n.srv.URL)
			key, _ := crypto.GenerateKey()
			chain, err := NewChain(context.Background(), []*rpc.Client{client}, stubConfig(t), key)
			if err != nil {
				t.Fatal(err)
			}
			set := DefaultSettings()
			set.HeartbeatEvery = 0
			r.k = New(nodeChain{r.f, chain}, set, r.alerts, r.beats, func(format string, args ...any) { r.logs = append(r.logs, sprintf(format, args...)) })
			for i := 0; i < 40 && r.k.Status(b).Kind != KindProtected; i++ {
				r.f.block(2)
				if i > 0 {
					n.block()
				}
				if err := r.k.Tick(context.Background()); err != nil {
					t.Fatalf("tick: %v", err)
				}
			}
			n.mu.Lock()
			defer n.mu.Unlock()
			if r.k.Status(b).Kind != KindProtected || len(n.mined) != 1 {
				t.Fatalf("after 40 blocks: status %+v, %d mined, %d sends to the node, %d taken; logs:\n%s", r.k.Status(b), len(n.mined), len(n.raw), len(n.accepted), strings.Join(r.logs, "\n"))
			}
			for _, raw := range n.raw {
				if tx := decodeRaw(t, raw); tx.Nonce() != stubGuardNonce {
					t.Errorf("a send at nonce %d: every send must be at nonce %d", tx.Nonce(), stubGuardNonce)
				}
			}
			for _, tx := range n.mined {
				cost := new(big.Int).Add(new(big.Int).Mul(tx.GasFeeCap(), new(big.Int).SetUint64(tx.Gas())), big.NewInt(1e9))
				if cost.Cmp(DefaultMaxCostWei) > 0 {
					t.Errorf("the mined protect may cost %s wei, over the cap %s", cost, DefaultMaxCostWei)
				}
			}
			for _, a := range r.alerts.got {
				if a.Kind == AlertProtectStuck && !strings.HasPrefix(a.Text, "Protect cannot be sent") {
					t.Errorf("stuck alert: %s", a.Text)
				}
			}
			t.Logf("%d sends to the node, %d taken, mined at block %d", len(n.raw), len(n.accepted), n.head)
			if r.k.busy() {
				t.Error("the keeper is still blocked after the protect mined")
			}
		})
	}
}
