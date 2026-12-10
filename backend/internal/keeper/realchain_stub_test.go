package keeper

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
	"tutela/backend/internal/rpcerr"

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
		"baseFeePerGas": "0x4c4b40", "gasLimit": "0x1c9c380", "gasUsed": "0x0", "miner": "0x" + strings.Repeat("00", 20),
		"stateRoot": "0x" + strings.Repeat("00", 32), "transactionsRoot": "0x" + strings.Repeat("00", 32), "receiptsRoot": "0x" + strings.Repeat("00", 32),
		"logsBloom": "0x" + strings.Repeat("00", 256), "difficulty": "0x0", "extraData": "0x", "sha3Uncles": "0x" + strings.Repeat("00", 32),
		"nonce": "0x0000000000000000", "mixHash": "0x" + strings.Repeat("00", 32),
	})
	n.value("eth_blockNumber", "0x64") // the head the header above shows
	n.value("eth_maxPriorityFeePerGas", "0xf4240")
	// The pending count includes what was sent, as a real node's does.
	n.on("eth_getTransactionCount", func([]json.RawMessage) any { return hexutil.EncodeUint64(stubGuardNonce + uint64(len(n.raw))) })
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return "0x" + strings.Repeat("ab", 32) })
	n.value("eth_getTransactionReceipt", nil) // a real node answers null for a hash it has not mined
	n.value("eth_getTransactionByHash", nil)  // and for a hash it does not hold
	n.value("eth_estimateGas", "0x1e8480")    // 2,000,000 gas simulated
	n.on("eth_call", oracleAnd(big.NewInt(1e9), func([]json.RawMessage) any { return "0x" }))
	return n
}

// oracleAnd answers the gas price oracle's getL1Fee with l1 and every other eth_call with other.
func oracleAnd(l1 *big.Int, other func([]json.RawMessage) any) func([]json.RawMessage) any {
	return func(p []json.RawMessage) any {
		var m struct {
			To string `json:"to"`
		}
		_ = json.Unmarshal(p[0], &m)
		if common.HexToAddress(m.To) == gasPriceOracle {
			return "0x" + common.Bytes2Hex(common.LeftPadBytes(l1.Bytes(), 32))
		}
		return other(p)
	}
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
	chain, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key)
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
	chain2, err := NewChain(ctx, []*rpc.Client{client}, cfg2, key)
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

// One backup RPC. When the main node fails, the backup answers; the keeper's reads go on.
func TestBackupRPC_takesOverWhenTheMainNodeFails(t *testing.T) {
	cfg := stubConfig(t)
	main, backup := scriptedNode(t), scriptedNode(t)
	cm, _ := rpc.Dial(main.srv.URL)
	cb, _ := rpc.Dial(backup.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{cm, cb}, cfg, key)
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
	if _, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key); err == nil {
		t.Error("a node on chain 1 was accepted")
	}
}

// The call that was simulated is the call that is sent: same data, suffix included.
func TestSimulate_andSend_useTheSameCallData(t *testing.T) {
	cfg := stubConfig(t)
	n := scriptedNode(t)
	var simulated string
	n.on("eth_call", oracleAnd(big.NewInt(1e9), func(p []json.RawMessage) any {
		var m struct {
			Data  string `json:"data"`
			Input string `json:"input"`
		}
		_ = json.Unmarshal(p[0], &m)
		simulated = m.Data + m.Input
		return "0x"
	}))
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, _ := NewChain(context.Background(), []*rpc.Client{client}, cfg, key)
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

func stubChain(t *testing.T) (*RealChain, *stubNode) {
	t.Helper()
	n := scriptedNode(t)
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{client}, stubConfig(t), key)
	if err != nil {
		t.Fatal(err)
	}
	return chain, n
}

// A replacement is the same call at the SAME nonce with both fees at least 12.5% higher, signed by the keeper, with the suffix.
func TestReplace_sameNonce_bothFeesRaised_sameCallDataSuffixIncluded(t *testing.T) {
	chain, n := stubChain(t)
	ctx := context.Background()
	first, err := chain.Send(ctx, addr(1), false, big.NewInt(555))
	if err != nil {
		t.Fatal(err)
	}
	next, err := chain.Replace(ctx, first, addr(1), false, big.NewInt(555))
	if err != nil {
		t.Fatal(err)
	}
	a, b := decodeRaw(t, n.raw[0]), decodeRaw(t, n.raw[1])
	floor := func(v *big.Int) *big.Int {
		return new(big.Int).Div(new(big.Int).Mul(v, big.NewInt(1125)), big.NewInt(1000))
	}
	if b.Nonce() != a.Nonce() || next.Nonce != first.Nonce {
		t.Fatalf("nonces %d and %d, want the same", a.Nonce(), b.Nonce())
	}
	if b.GasTipCap().Cmp(floor(a.GasTipCap())) < 0 || b.GasFeeCap().Cmp(floor(a.GasFeeCap())) < 0 {
		t.Errorf("fees tip %s->%s cap %s->%s: both must rise by at least 12.5%%", a.GasTipCap(), b.GasTipCap(), a.GasFeeCap(), b.GasFeeCap())
	}
	if !bytes.Equal(a.Data(), b.Data()) || !bytes.HasSuffix(b.Data(), mustSuffix(t, stubConfig(t).BuilderCode.Value)) {
		t.Error("the replacement is not the same call with the suffix")
	}
}

func TestCancel_isAZeroValueTransferToItself_atTheSameNonce_withHigherFees(t *testing.T) {
	chain, n := stubChain(t)
	ctx := context.Background()
	first, _ := chain.Send(ctx, addr(1), false, big.NewInt(555))
	c, err := chain.Cancel(ctx, first)
	if err != nil {
		t.Fatal(err)
	}
	a, tx := decodeRaw(t, n.raw[0]), decodeRaw(t, n.raw[1])
	if tx.Nonce() != a.Nonce() || tx.To() == nil || *tx.To() != chain.Address() || tx.Value().Sign() != 0 || len(tx.Data()) != 0 || tx.Gas() != 21_000 {
		t.Errorf("cancel nonce %d to %v value %s data %x gas %d", tx.Nonce(), tx.To(), tx.Value(), tx.Data(), tx.Gas())
	}
	if tx.GasFeeCap().Cmp(a.GasFeeCap()) <= 0 || tx.GasTipCap().Cmp(a.GasTipCap()) <= 0 || c.Nonce != first.Nonce {
		t.Error("the cancel does not pay more than the transaction it replaces")
	}
}

// The cost cap: a replacement whose gas x fee cap passes the cap is refused with ErrCostCap and nothing is sent, on the main node or the backup.
func TestReplace_overTheCostCap_isRefused_nothingSent(t *testing.T) {
	chain, n := stubChain(t)
	ctx := context.Background()
	first, err := chain.Send(ctx, addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatal(err)
	}
	// The cap is exactly what the first transaction costs (gas x fee cap): there is no room for a bump.
	chain.SetMaxCostWei(new(big.Int).Mul(first.FeeCap, new(big.Int).SetUint64(2_400_000)))
	if _, err := chain.Replace(ctx, first, addr(1), false, big.NewInt(1)); !errors.Is(err, ErrCostCap) {
		t.Fatalf("err %v, want ErrCostCap", err)
	}
	if len(n.raw) != 1 {
		t.Errorf("%d transactions sent, want only the first", len(n.raw))
	}
	// A cancel is a 21,000 gas transfer: its total cost is far under the cap, so it still goes.
	if _, err := chain.Cancel(ctx, first); err != nil {
		t.Errorf("cancel err %v", err)
	}
}

func TestCancelNonce_eachAttemptDoublesTheFee_atTheGivenNonce(t *testing.T) {
	chain, n := stubChain(t)
	ctx := context.Background()
	if _, err := chain.CancelNonce(ctx, 12, 0); err != nil {
		t.Fatal(err)
	}
	if _, err := chain.CancelNonce(ctx, 12, 1); err != nil {
		t.Fatal(err)
	}
	a, b := decodeRaw(t, n.raw[0]), decodeRaw(t, n.raw[1])
	if a.Nonce() != 12 || b.Nonce() != 12 || b.GasFeeCap().Cmp(new(big.Int).Mul(a.GasFeeCap(), big.NewInt(2))) != 0 {
		t.Errorf("nonces %d %d fees %s %s", a.Nonce(), b.Nonce(), a.GasFeeCap(), b.GasFeeCap())
	}
}

func TestReceipt_isNilWhenNotMined_andNoncesReadLatestAndPending(t *testing.T) {
	chain, n := stubChain(t)
	n.on("eth_getTransactionReceipt", func([]json.RawMessage) any { return nil })
	r, err := chain.Receipt(context.Background(), common.HexToHash("0x01"))
	if err != nil || r != nil {
		t.Fatalf("receipt %v err %v", r, err)
	}
	n.on("eth_getTransactionCount", func(p []json.RawMessage) any {
		var tag string
		_ = json.Unmarshal(p[1], &tag)
		if tag == "pending" {
			return "0x9"
		}
		return "0x7"
	})
	l, p, err := chain.Nonces(context.Background())
	if err != nil || l != 7 || p != 9 {
		t.Errorf("latest %d pending %d err %v", l, p, err)
	}
}

// Anvil suggests a 1 gwei priority fee. With the default cost cap the first send is not refused: maxFeePerGas is held to
// (cap - L1 fee) / gas / 1.125^3 (room for three bumps), and the priority fee to maxFeePerGas minus the base fee. The gas is the simulated gas plus 20%.
func TestSend_aHighSuggestedTip_isClamped_notRefused_atTheDefaultCap_bothFieldsAndTheGas(t *testing.T) {
	chain, n := stubChain(t)
	l1 := big.NewInt(1e13)
	n.value("eth_maxPriorityFeePerGas", "0x3b9aca00") // 1 gwei, as Anvil suggests
	n.value("eth_estimateGas", "0x1e8480")            // 2,000,000 simulated
	n.on("eth_call", oracleAnd(l1, func([]json.RawMessage) any { return "0x" }))
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatalf("the send was refused: %v", err)
	}
	tx := decodeRaw(t, n.raw[0])
	const gas, baseFee = 2_400_000, 5_000_000 // 2,000,000 + 20%; the stub's base fee
	allowed := new(big.Int).Div(new(big.Int).Sub(DefaultMaxCostWei, l1), big.NewInt(gas))
	wantCap := headroom(allowed, DefaultBumpRoom) // the first send leaves room for 3 bumps of 12.5%
	wantTip := new(big.Int).Sub(wantCap, big.NewInt(baseFee))
	if tx.Gas() != gas || tx.GasFeeCap().Cmp(wantCap) != 0 || tx.GasTipCap().Cmp(wantTip) != 0 {
		t.Errorf("gas %d maxFeePerGas %s maxPriorityFeePerGas %s, want gas %d, %s and %s", tx.Gas(), tx.GasFeeCap(), tx.GasTipCap(), gas, wantCap, wantTip)
	}
	if sent.Gas != gas || sent.L1Fee.Cmp(l1) != 0 || sent.FeeCap.Cmp(wantCap) != 0 || sent.TipCap.Cmp(wantTip) != 0 {
		t.Errorf("the Sent record %+v does not carry the gas, the L1 fee and both fields for the log", sent)
	}
	if total := new(big.Int).Add(new(big.Int).Mul(tx.GasFeeCap(), big.NewInt(int64(tx.Gas()))), l1); total.Cmp(DefaultMaxCostWei) > 0 {
		t.Errorf("total cost %s over the cap", total)
	}
}

// A normal Base tip (0.001 gwei) is not touched by the clamp.
func TestSend_aNormalTip_staysAsSuggested(t *testing.T) {
	chain, n := stubChain(t)
	if _, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1)); err != nil {
		t.Fatal(err)
	}
	tx := decodeRaw(t, n.raw[0])
	if tx.GasTipCap().Cmp(big.NewInt(1_000_000)) != 0 || tx.GasFeeCap().Cmp(big.NewInt(2*5_000_000+1_000_000)) != 0 {
		t.Errorf("tip %s fee cap %s", tx.GasTipCap(), tx.GasFeeCap())
	}
}

// The base fee alone already passes the cap: the send is refused with ErrBaseFeeAboveCap and nothing is sent.
func TestSend_baseFeeAboveTheCap_isRefused_withTheReason_nothingSent(t *testing.T) {
	chain, n := stubChain(t)
	n.mu.Lock()
	blk := n.answers["eth_getBlockByNumber"](nil).(map[string]any)
	n.mu.Unlock()
	blk["baseFeePerGas"] = "0xbebc200" // 200,000,000 wei x 2,400,000 gas = 4.8e14, over the 3e14 cap
	n.value("eth_getBlockByNumber", blk)
	_, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if !errors.Is(err, ErrBaseFeeAboveCap) || !errors.Is(err, ErrCostCap) || !strings.Contains(err.Error(), "the cost cap is below the base fee") {
		t.Fatalf("err %v", err)
	}
	if len(n.raw) != 0 {
		t.Error("a transaction was sent")
	}
}

// Base's L1 fee cannot be read: the cost is unknown, so the send is refused with the reason. Nothing is guessed.
func TestSend_l1FeeUnreadable_isRefused_nothingSent(t *testing.T) {
	chain, n := stubChain(t)
	n.mu.Lock()
	delete(n.answers, "eth_call") // the oracle does not answer
	n.mu.Unlock()
	_, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if !errors.Is(err, ErrL1FeeUnreadable) {
		t.Fatalf("err %v", err)
	}
	if len(n.raw) != 0 {
		t.Error("a transaction was sent")
	}
	// A bump and a cancel are refused the same way.
	if _, err := chain.Replace(context.Background(), Sent{Nonce: 1, TipCap: big.NewInt(1), FeeCap: big.NewInt(2)}, addr(1), false, big.NewInt(1)); !errors.Is(err, ErrL1FeeUnreadable) {
		t.Errorf("replace err %v", err)
	}
}

// The gas limit is the simulated gas plus a fixed 20%, not a large default; a failed simulation sends nothing.
func TestSend_gasIsTheSimulatedGasPlusTwentyPercent(t *testing.T) {
	chain, n := stubChain(t)
	n.value("eth_estimateGas", "0x186a0") // 100,000
	if _, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1)); err != nil {
		t.Fatal(err)
	}
	if got := decodeRaw(t, n.raw[0]).Gas(); got != 120_000 {
		t.Errorf("gas %d, want 120000", got)
	}
	n.mu.Lock()
	delete(n.answers, "eth_estimateGas")
	n.mu.Unlock()
	if _, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1)); err == nil || len(n.raw) != 1 {
		t.Errorf("err %v, %d sent: a call that cannot be simulated must not be sent", err, len(n.raw))
	}
}

// A bump stays inside the cap: when +12.5% on both fields would pass it, it is ErrCostCap and nothing is sent.
func TestReplace_bumpPassingTheCap_isRefused(t *testing.T) {
	chain, n := stubChain(t)
	first, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatal(err)
	}
	chain.SetMaxCostWei(new(big.Int).Add(new(big.Int).Mul(first.FeeCap, new(big.Int).SetUint64(first.Gas)), first.L1Fee)) // exactly the first one's cost
	if _, err := chain.Replace(context.Background(), first, addr(1), false, big.NewInt(1)); !errors.Is(err, ErrCostCap) || errors.Is(err, ErrBaseFeeAboveCap) {
		t.Fatalf("err %v, want ErrCostCap for the bump", err)
	}
	if len(n.raw) != 1 {
		t.Errorf("%d sent", len(n.raw))
	}
}

// The default cap is about $0.50: 3e14 wei at 1,689.45 USD per ETH (Chainlink ETH/USD at the pinned fork block).
func TestDefaultMaxCostWei_isAboutFiftyCents(t *testing.T) {
	usd := new(big.Float).Quo(new(big.Float).SetInt(DefaultMaxCostWei), big.NewFloat(1e18))
	usd.Mul(usd, big.NewFloat(1689.45))
	got, _ := usd.Float64()
	if got < 0.45 || got > 0.55 {
		t.Errorf("default cap is $%.3f", got)
	}
	chain, _ := stubChain(t)
	if chain.maxCost.Cmp(DefaultMaxCostWei) != 0 {
		t.Error("a new chain does not start with the default cap")
	}
}

// A node that never answers eth_getLogs: the cycle ends with an error inside the per-request deadline (300 ms here), the error is logged, and
// the next cycle runs and works once the node answers. One hung call never blocks the keeper for good.
func TestTick_aHungLogQuery_endsWithinTheDeadline_andTheNextCycleRuns(t *testing.T) {
	n := scriptedNode(t)
	release := make(chan struct{})
	n.mu.Lock()
	n.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	n.mu.Unlock()
	hang := make(chan struct{}, 1)
	hang <- struct{}{} // the first getLogs hangs
	inner := n.srv.Config.Handler
	n.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		if bytes.Contains(body, []byte("eth_getLogs")) {
			select {
			case <-hang:
				select {
				case <-release:
				case <-r.Context().Done():
				}
				return
			default:
			}
		}
		inner.ServeHTTP(w, r)
	})
	t.Cleanup(func() { close(release) })
	n.value("eth_getBalance", "0x4563918244f40000")
	client, err := DialClient(context.Background(), n.srv.URL, 300*time.Millisecond) // a deadline on each request
	if err != nil {
		t.Fatal(err)
	}
	key, _ := crypto.GenerateKey()
	cfg := stubConfig(t)
	cfg.DeployBlock = 90 // under the stub's head 100, so the rule scan asks for logs
	chain, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key)
	if err != nil {
		t.Fatal(err)
	}
	var logs []string
	set := DefaultSettings()
	set.HeartbeatEvery = 0
	beats := &recBeats{}
	k := New(chain, set, nil, beats, func(f string, a ...any) { logs = append(logs, sprintf(f, a...)) })
	clock := time.Unix(3_000_000, 0)
	k.now = func() time.Time { return clock }
	start := time.Now()
	if err := k.Tick(context.Background()); err == nil {
		t.Fatal("the hung query was not an error")
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("the cycle took %s with a 300 ms call deadline", took)
	}
	if !strings.Contains(strings.Join(logs, "\n"), "cannot read the rule logs") {
		t.Errorf("the failure was not logged: %v", logs)
	}
	if beats.n != 0 {
		t.Error("a heartbeat went out for a failed cycle")
	}
	clock = clock.Add(time.Minute) // past the retry back-off
	if err := k.Tick(context.Background()); err != nil {
		t.Fatalf("the next cycle failed: %v", err)
	}
	if beats.n != 1 {
		t.Errorf("heartbeats %d after the next, healthy cycle", beats.n)
	}
}

// The first send leaves room: three bumps of at least 12.5% all fit, the last one reaches the full cap, a fourth is refused.
func TestReplace_threeBumpsFitUnderTheCap_theLastReachesIt_theFourthIsRefused(t *testing.T) {
	chain, n := stubChain(t)
	n.value("eth_maxPriorityFeePerGas", "0x3b9aca00") // Anvil's 1 gwei: the suggestion is above the cap from the start
	ctx := context.Background()
	l1 := big.NewInt(1e9) // the stub's default L1 fee
	allowed := new(big.Int).Div(new(big.Int).Sub(DefaultMaxCostWei, l1), big.NewInt(2_400_000))
	prev, err := chain.Send(ctx, addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatal(err)
	}
	if prev.FeeCap.Cmp(allowed) >= 0 {
		t.Fatalf("first fee cap %s is not under the cap %s", prev.FeeCap, allowed)
	}
	for i := 1; i <= 3; i++ {
		next, err := chain.Replace(ctx, prev, addr(1), false, big.NewInt(1))
		if err != nil {
			t.Fatalf("bump %d refused: %v", i, err)
		}
		min := new(big.Int).Div(new(big.Int).Mul(prev.FeeCap, big.NewInt(1125)), big.NewInt(1000))
		if next.FeeCap.Cmp(min) < 0 || next.TipCap.Cmp(new(big.Int).Div(new(big.Int).Mul(prev.TipCap, big.NewInt(1125)), big.NewInt(1000))) < 0 {
			t.Errorf("bump %d: fee cap %s -> %s, tip %s -> %s, want both up at least 12.5%%", i, prev.FeeCap, next.FeeCap, prev.TipCap, next.TipCap)
		}
		if total := new(big.Int).Add(new(big.Int).Mul(next.FeeCap, new(big.Int).SetUint64(next.Gas)), next.L1Fee); total.Cmp(DefaultMaxCostWei) > 0 {
			t.Errorf("bump %d costs %s, over the cap", i, total)
		}
		prev = next
	}
	if prev.FeeCap.Cmp(allowed) != 0 {
		t.Errorf("the last bump is at %s, want the full cap %s", prev.FeeCap, allowed)
	}
	if _, err := chain.Replace(ctx, prev, addr(1), false, big.NewInt(1)); !errors.Is(err, ErrCostCap) {
		t.Errorf("the fourth bump: %v, want ErrCostCap", err)
	}
}

// One request to a node that never answers ends at the per-request deadline, with no context deadline from the caller.
func TestDialClient_aSingleRequest_endsAtThePerRequestDeadline(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })
	client, err := DialClient(context.Background(), srv.URL, 300*time.Millisecond)
	if err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	var out string
	err = client.CallContext(context.Background(), &out, "eth_blockNumber") // no deadline from the caller
	if err == nil {
		t.Fatal("an unanswered request was not an error")
	}
	if took := time.Since(start); took > 3*time.Second {
		t.Fatalf("the request took %s with a 300 ms per-request deadline", took)
	}
	if strings.Contains(rpcerr.Safe(err).Error(), srv.URL) {
		t.Error("the error holds the address")
	}
}

// Every estimate is made at the block the keeper read, never at the node's default (pending on many nodes). A node whose pending
// state already holds the keeper's own held protect refuses an estimate of the replacement; the same call at the latest block
// passes. The replacement must still go out.
func TestReplace_estimatesAtTheHeadBlock_notThePendingState(t *testing.T) {
	chain, n := stubChain(t)
	first, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatal(err)
	}
	var sawBlock string
	n.on("eth_estimateGas", func(p []json.RawMessage) any {
		if len(p) < 2 {
			return rpcFail{3, "execution reverted"} // no block given: the node's default is the pending state
		}
		var tag string
		_ = json.Unmarshal(p[1], &tag)
		sawBlock = tag
		if tag == "pending" {
			return rpcFail{3, "execution reverted"}
		}
		return "0x1e8480"
	})
	if _, err := chain.Replace(context.Background(), first, addr(1), false, big.NewInt(1)); err != nil {
		t.Fatalf("the replacement was refused: %v", err)
	}
	if sawBlock != "0x64" { // the stub's head is block 100
		t.Errorf("the estimate was made at %q, want the head block 0x64", sawBlock)
	}
	if len(n.raw) != 2 {
		t.Errorf("%d transactions sent, want the first and its replacement", len(n.raw))
	}
}

// RealChain level: the node keeps the transaction but the answer fails with a transport error. Send returns the signed hash and
// the nonce with an UnconfirmedSend error, so the keeper can track it. A refusal the node answers (a JSON-RPC error) is not
// ambiguous: nothing was taken.
func TestSend_aTransportErrorAfterTheNodeKeptIt_returnsTheSignedHashAndNonce(t *testing.T) {
	chain, n := stubChain(t)
	n.mu.Lock()
	delete(n.answers, "eth_sendRawTransaction")
	n.answers["eth_sendRawTransaction"] = func([]json.RawMessage) any { return nil }
	n.mu.Unlock()
	// The stub records the raw transaction before it answers; an HTTP 500 answer is a transport error to the client.
	srv := n.srv.Config.Handler
	n.srv.Config.Handler = http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		body, _ := io.ReadAll(r.Body)
		r.Body = io.NopCloser(bytes.NewReader(body))
		if bytes.Contains(body, []byte("eth_sendRawTransaction")) {
			srv.ServeHTTP(httptest.NewRecorder(), r) // the node takes it...
			w.WriteHeader(http.StatusBadGateway)     // ...and the answer is lost
			return
		}
		srv.ServeHTTP(w, r)
	})
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if !errors.As(err, &u) {
		t.Fatalf("err %v, want an UnconfirmedSend", err)
	}
	if len(n.raw) != 1 {
		t.Fatalf("%d transactions reached the node", len(n.raw))
	}
	tx := decodeRaw(t, n.raw[0])
	if sent.Hash != tx.Hash() || sent.Nonce != tx.Nonce() || u.Sent.Hash != sent.Hash {
		t.Errorf("returned hash %s nonce %d, the node holds %s nonce %d", sent.Hash, sent.Nonce, tx.Hash(), tx.Nonce())
	}
}

func TestSend_aJSONRPCRefusal_isNotAmbiguous_nothingIsTracked(t *testing.T) {
	chain, n := stubChain(t)
	n.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32003, "nonce too low"} })
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if err == nil || errors.As(err, &u) || sent.Hash != (common.Hash{}) {
		t.Errorf("sent %+v err %v: a refusal the node answered must not be tracked as in flight", sent, err)
	}
}

// Two nodes that share one pool (the nonce each reports counts the transactions sent to either).
func sharedPoolNodes(t *testing.T) (first, backup *stubNode, chain *RealChain) {
	t.Helper()
	first, backup = scriptedNode(t), scriptedNode(t)
	count := func([]json.RawMessage) any {
		return hexutil.EncodeUint64(stubGuardNonce + uint64(len(first.raw)+len(backup.raw)))
	}
	first.on("eth_getTransactionCount", count)
	backup.on("eth_getTransactionCount", count)
	c1, _ := rpc.Dial(first.srv.URL)
	c2, _ := rpc.Dial(backup.srv.URL)
	key, _ := crypto.GenerateKey()
	chain, err := NewChain(context.Background(), []*rpc.Client{c1, c2}, stubConfig(t), key)
	if err != nil {
		t.Fatal(err)
	}
	return first, backup, chain
}

// M1: with a backup node, a send whose answer is lost on the first node must NOT be run again on the backup: the backup would
// read the pending nonce (which counts the first node's transaction) and sign a second protect at the next nonce.
func TestBackup_aLostSendAnswerOnTheFirstNode_isNotSentAgainOnTheBackup(t *testing.T) {
	first, backup, chain := sharedPoolNodes(t)
	first.loseSendAnswer = true // the first node keeps the transaction and its answer is lost
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if !errors.As(err, &u) {
		t.Fatalf("err %v nonce %d, want an UnconfirmedSend", err, sent.Nonce)
	}
	if len(first.raw) != 1 || len(backup.raw) != 0 {
		t.Fatalf("signed nonces: first node %d transactions, backup %d: want only the first node's, at nonce %d", len(first.raw), len(backup.raw), stubGuardNonce)
	}
	if sent.Nonce != stubGuardNonce || sent.Hash != decodeRaw(t, first.raw[0]).Hash() {
		t.Errorf("returned nonce %d hash %s: want the first node's transaction", sent.Nonce, sent.Hash)
	}
}

// M1, the other shape: the backup would refuse (a JSON-RPC error). The refusal must not replace the UnconfirmedSend, or
// nothing would be tracked.
func TestBackup_theBackupRefusing_doesNotHideTheUnconfirmedSend(t *testing.T) {
	first, backup, chain := sharedPoolNodes(t)
	first.loseSendAnswer = true
	backup.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32003, "nonce too low"} })
	_, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	var u *UnconfirmedSend
	if !errors.As(err, &u) {
		t.Fatalf("err %v, want the UnconfirmedSend, not the backup's refusal", err)
	}
}

// Failover still works: a send the first node clearly refuses (a JSON-RPC answer) goes to the backup, once.
func TestBackup_aClearRefusalOnTheFirstNode_stillFailsOverToTheBackup(t *testing.T) {
	first, backup, chain := sharedPoolNodes(t)
	first.on("eth_sendRawTransaction", func([]json.RawMessage) any { return rpcFail{-32003, "insufficient funds"} })
	sent, err := chain.Send(context.Background(), addr(1), false, big.NewInt(1))
	if err != nil {
		t.Fatalf("the backup did not take the send: %v", err)
	}
	if len(backup.raw) != 1 || sent.Hash != decodeRaw(t, backup.raw[0]).Hash() {
		t.Errorf("backup holds %d transactions", len(backup.raw))
	}
}

// On mainnet the keeper signs only with the configured keeper account: the gas wallet the low-gas alert and the
// heartbeat watch. A key for another account is refused before any call to the node.
func TestNewChain_mainnet_refusesAKeyThatIsNotTheConfiguredKeeper(t *testing.T) {
	cfg := stubConfig(t)
	cfg.Mode = config.ModeMainnet
	cfg.Keeper = common.HexToAddress("0xCd7c69936C854757A70649E824CE47cCcD95B9f9")
	n := scriptedNode(t)
	client, _ := rpc.Dial(n.srv.URL)
	key, _ := crypto.GenerateKey()
	_, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key)
	if err == nil || !strings.Contains(err.Error(), "not the configured keeper") {
		t.Fatalf("NewChain = %v, want a refusal of a key that is not the configured keeper", err)
	}
	n.mu.Lock()
	got := n.calls["eth_chainId"]
	n.mu.Unlock()
	if got != 0 {
		t.Errorf("the node was called %d times before the refusal", got)
	}
	cfg.Keeper = common.Address{}
	if _, err := NewChain(context.Background(), []*rpc.Client{client}, cfg, key); err == nil ||
		!strings.Contains(err.Error(), "names no keeper account") {
		t.Errorf("NewChain with no keeper account in a mainnet config = %v, want a refusal", err)
	}
}

func TestNewChain_mainnet_acceptsTheConfiguredKeeper_forkAcceptsAFreshKey(t *testing.T) {
	key, _ := crypto.GenerateKey()
	n := scriptedNode(t)
	client, _ := rpc.Dial(n.srv.URL)
	mainnet := stubConfig(t)
	mainnet.Mode = config.ModeMainnet
	mainnet.Keeper = crypto.PubkeyToAddress(key.PublicKey)
	if _, err := NewChain(context.Background(), []*rpc.Client{client}, mainnet, key); err != nil {
		t.Errorf("mainnet with the configured keeper's key: %v", err)
	}
	fresh, _ := crypto.GenerateKey()
	if _, err := NewChain(context.Background(), []*rpc.Client{client}, stubConfig(t), fresh); err != nil {
		t.Errorf("fork with a fresh key per run: %v", err)
	}
}
