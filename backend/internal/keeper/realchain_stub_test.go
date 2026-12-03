package keeper

import (
	"bytes"
	"context"
	"encoding/json"
	"math/big"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
)

const stubGuardNonce = 7

func stubConfig(t *testing.T) config.Config {
	t.Helper()
	cfg, err := config.Load("../../..")
	if err != nil {
		t.Fatal(err)
	}
	return cfg
}

func scriptedNode(t *testing.T) *stubNode {
	n := newStubNode(t)
	n.value("eth_chainId", "0x2105") // 8453
	n.value("eth_getBlockByNumber", map[string]any{
		"number": "0x64", "hash": "0x" + strings.Repeat("11", 32), "parentHash": "0x" + strings.Repeat("22", 32), "timestamp": "0x1000",
		"baseFeePerGas": "0x5f5e100", "gasLimit": "0x1c9c380", "gasUsed": "0x0", "miner": "0x" + strings.Repeat("00", 20),
		"stateRoot": "0x" + strings.Repeat("00", 32), "transactionsRoot": "0x" + strings.Repeat("00", 32), "receiptsRoot": "0x" + strings.Repeat("00", 32),
		"logsBloom": "0x" + strings.Repeat("00", 256), "difficulty": "0x0", "extraData": "0x", "sha3Uncles": "0x" + strings.Repeat("00", 32),
		"nonce": "0x0000000000000000", "mixHash": "0x" + strings.Repeat("00", 32),
	})
	n.value("eth_maxPriorityFeePerGas", "0x3b9aca00")
	n.value("eth_getTransactionCount", hexutil.EncodeUint64(stubGuardNonce))
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return "0x" + strings.Repeat("ab", 32) })
	return n
}

func decodeRaw(t *testing.T, raw string) *types.Transaction {
	t.Helper()
	tx := new(types.Transaction)
	if err := tx.UnmarshalBinary(common.FromHex(raw)); err != nil {
		t.Fatal(err)
	}
	return tx
}

// R21: every keeper transaction carries the Builder Code suffix of the shared config. Two sends use two nonces, in order.
func TestSend_everyTransactionCarriesTheSuffixOfTheConfig_andUsesConsecutiveNonces(t *testing.T) {
	cfg := stubConfig(t)
	n := scriptedNode(t)
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key, 0)
	if err != nil {
		t.Fatal(err)
	}
	wantSuffix, err := BuilderCodeSuffix(cfg.BuilderCode.Value)
	if err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := chain.Head(ctx); err != nil {
		t.Fatal(err)
	}
	for i, max := range []int64{111, 222} {
		if _, err := chain.Send(ctx, addr(byte(i+1)), i == 1, big.NewInt(max)); err != nil {
			t.Fatal(err)
		}
	}
	if len(n.raw) != 2 {
		t.Fatalf("%d transactions sent", len(n.raw))
	}
	selector := crypto.Keccak256([]byte("protect(address,bool,uint256)"))[:4]
	for i, raw := range n.raw {
		tx := decodeRaw(t, raw)
		data := tx.Data()
		if !bytes.HasSuffix(data, wantSuffix) {
			t.Errorf("tx %d data does not end with the Builder Code suffix %x", i, wantSuffix)
		}
		if !bytes.HasPrefix(data, selector) || len(data) != 4+3*32+len(wantSuffix) {
			t.Errorf("tx %d data %x is not protect(address,bool,uint256) plus the suffix", i, data)
		}
		if tx.Nonce() != stubGuardNonce+uint64(i) || tx.To() == nil || *tx.To() != cfg.Guard || tx.ChainId().Uint64() != 8453 {
			t.Errorf("tx %d nonce %d to %v chain %v", i, tx.Nonce(), tx.To(), tx.ChainId())
		}
		from, err := types.Sender(types.LatestSignerForChainID(tx.ChainId()), tx)
		if err != nil || from != chain.Address() {
			t.Errorf("tx %d signed by %v (%v), want the keeper account", i, from, err)
		}
	}
	// The suffix follows the config value: another code gives another suffix.
	cfg2 := cfg
	cfg2.BuilderCode.Value = "bc_other"
	chain2, err := NewChain(ctx, []*rpc.Client{client}, cfg2, key, 0)
	if err != nil {
		t.Fatal(err)
	}
	_, _ = chain2.Head(ctx)
	if _, err := chain2.Send(ctx, addr(3), false, big.NewInt(1)); err != nil {
		t.Fatal(err)
	}
	if got := decodeRaw(t, n.raw[2]).Data(); !bytes.HasSuffix(got, mustSuffix(t, "bc_other")) || bytes.HasSuffix(got, wantSuffix) {
		t.Errorf("the suffix did not follow the config value")
	}
}

func mustSuffix(t *testing.T, code string) []byte {
	t.Helper()
	s, err := BuilderCodeSuffix(code)
	if err != nil {
		t.Fatal(err)
	}
	return s
}

// A nonce is read from the node once per cycle, not once per send; a failed send makes the next one read it again.
func TestSend_nonceIsReadOncePerCycle_andAgainAfterAFailedSend(t *testing.T) {
	cfg := stubConfig(t)
	n := scriptedNode(t)
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, _ := NewChain(context.Background(), []*rpc.Client{client}, cfg, key, 0)
	ctx := context.Background()
	_, _ = chain.Head(ctx)
	base := n.calls["eth_getTransactionCount"]
	_, _ = chain.Send(ctx, addr(1), false, big.NewInt(1))
	_, _ = chain.Send(ctx, addr(2), false, big.NewInt(1))
	if got := n.calls["eth_getTransactionCount"] - base; got != 1 {
		t.Errorf("nonce read %d times for 2 sends in one cycle", got)
	}
	delete(n.answers, "eth_sendRawTransaction") // the node now refuses the send
	if _, err := chain.Send(ctx, addr(3), false, big.NewInt(1)); err == nil {
		t.Fatal("a refused send was not an error")
	}
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return "0x" + strings.Repeat("ab", 32) })
	if _, err := chain.Send(ctx, addr(4), false, big.NewInt(1)); err != nil {
		t.Fatal(err)
	}
	if got := n.calls["eth_getTransactionCount"] - base; got != 2 {
		t.Errorf("nonce read %d times, want a fresh read after the failed send", got)
	}
}

// R20: one backup RPC. When the main node fails, the backup answers; the keeper's reads go on.
func TestBackupRPC_takesOverWhenTheMainNodeFails(t *testing.T) {
	cfg := stubConfig(t)
	main, backup := scriptedNode(t), scriptedNode(t)
	cm, _ := rpc.Dial(main.srv.URL)
	cb, _ := rpc.Dial(backup.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{cm, cb}, cfg, key, 0)
	if err != nil {
		t.Fatal(err)
	}
	main.mu.Lock()
	main.fail = true
	main.mu.Unlock()
	h, err := chain.Head(context.Background())
	if err != nil || h.Number != 0x64 || h.Time != 0x1000 {
		t.Fatalf("head %+v err %v: the backup did not answer", h, err)
	}
	if backup.calls["eth_getBlockByNumber"] == 0 {
		t.Error("the backup was never asked")
	}
	// Both nodes down: an error that holds no address.
	backup.mu.Lock()
	backup.fail = true
	backup.mu.Unlock()
	_, err = chain.Head(context.Background())
	if err == nil || strings.Contains(err.Error(), "127.0.0.1") {
		t.Errorf("error %v", err)
	}
}

func TestNewChain_refusesAnotherChain(t *testing.T) {
	cfg := stubConfig(t)
	n := scriptedNode(t)
	n.value("eth_chainId", "0x1")
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	if _, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key, 0); err == nil {
		t.Error("a node on chain 1 was accepted")
	}
}

// The call that was simulated is the call that is sent: same data, suffix included.
func TestSimulate_andSend_useTheSameCallData(t *testing.T) {
	cfg := stubConfig(t)
	n := scriptedNode(t)
	var simulated string
	n.on("eth_call", func(p []json.RawMessage) any {
		var m struct {
			Data  string `json:"data"`
			Input string `json:"input"`
			To    string `json:"to"`
		}
		_ = json.Unmarshal(p[0], &m)
		simulated = m.Data + m.Input
		return "0x"
	})
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, _ := NewChain(context.Background(), []*rpc.Client{client}, cfg, key, 0)
	ctx := context.Background()
	_, _ = chain.Head(ctx)
	borrower, max := addr(9), big.NewInt(424242)
	if res, err := chain.Simulate(ctx, borrower, true, max); err != nil || !res.OK {
		t.Fatalf("simulate %+v %v", res, err)
	}
	if _, err := chain.Send(ctx, borrower, true, max); err != nil {
		t.Fatal(err)
	}
	if got := common.Bytes2Hex(decodeRaw(t, n.raw[0]).Data()); got != strings.TrimPrefix(simulated, "0x") {
		t.Errorf("sent %s, simulated %s", got, simulated)
	}
}
