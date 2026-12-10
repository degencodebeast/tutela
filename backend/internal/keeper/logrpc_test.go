package keeper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"math"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"
)

// ruleLog is a stub node's answer for one RuleSet or Revoked log of the guard.
func ruleLog(t *testing.T, chain *RealChain, borrower common.Address, block, index uint64, revoked bool) map[string]any {
	t.Helper()
	ev := chain.cfg.GuardABI.Events["RuleSet"]
	if revoked {
		ev = chain.cfg.GuardABI.Events["Revoked"]
	}
	return map[string]any{
		"address": chain.cfg.Guard.Hex(), "topics": []string{ev.ID.Hex(), common.BytesToHash(borrower.Bytes()).Hex()},
		"data": "0x", "blockNumber": hexutil.EncodeUint64(block), "transactionHash": "0x" + strings.Repeat("ab", 32),
		"transactionIndex": "0x0", "blockHash": "0x" + strings.Repeat("11", 32), "logIndex": hexutil.EncodeUint64(index), "removed": false,
	}
}

// logRange reads the from and to blocks of a stub node's eth_getLogs request.
func logRange(t *testing.T, params []json.RawMessage) (from, to uint64) {
	t.Helper()
	var q struct{ FromBlock, ToBlock string }
	if err := json.Unmarshal(params[0], &q); err != nil {
		t.Fatal(err)
	}
	from, err1 := hexutil.DecodeUint64(q.FromBlock)
	to, err2 := hexutil.DecodeUint64(q.ToBlock)
	if err1 != nil || err2 != nil {
		t.Fatalf("log range %q %q", q.FromBlock, q.ToBlock)
	}
	return
}

// A stub chain 1,000,000 blocks past the deploy block, on a node that refuses a range above its limit as too large: the keeper
// shrinks the range and goes on, finds the rule, and does not ask for every block one by one.
func TestRuleScan_aNodeThatRefusesLargeRanges_isScannedInFullWithAShrunkRange(t *testing.T) {
	const deploy, limit = 90, 2000
	head := uint64(deploy + 1_000_000)
	chain, n := stubChain(t)
	chain.cfg.DeployBlock = deploy
	b := addr(5)
	n.value("eth_blockNumber", hexutil.EncodeUint64(head))
	refused, widest := 0, uint64(0)
	n.on("eth_getLogs", func(p []json.RawMessage) any {
		from, to := logRange(t, p)
		if to-from+1 > limit {
			refused++
			return rpcFail{code: -32602, msg: fmt.Sprintf("query exceeds max block range %d", limit)}
		}
		widest = max(widest, to-from+1)
		if from <= 95 && 95 <= to {
			return []any{ruleLog(t, chain, b, 95, 0, false)}
		}
		return []any{}
	})
	var events []RuleEvent
	var covered uint64
	from := uint64(deploy)
	calls := 0
	for from <= head && calls < 5000 {
		ev, cov, err := chain.RuleEvents(context.Background(), from, min(from+DefaultScanRange-1, head))
		if err != nil {
			t.Fatalf("scan from %d: %v", from, err)
		}
		events, covered = append(events, ev...), cov
		if cov < from {
			t.Fatalf("no progress at %d", from)
		}
		from = cov + 1
		calls++
	}
	if covered != head {
		t.Fatalf("covered %d, want the head %d", covered, head)
	}
	if len(events) != 1 || events[0].Borrower != b || events[0].Block != 95 {
		t.Fatalf("events %+v, want the one RuleSet at block 95", events)
	}
	if refused > 25 || widest > limit {
		t.Errorf("%d refused queries (widest accepted %d): the range was not shrunk once and kept", refused, widest)
	}
}

// A node behind the keeper's head: the range end is clamped to the head of the node that answers, and the cursor reports it.
func TestRuleEvents_clampsTheEndToTheHeadOfTheNodeThatAnswers(t *testing.T) {
	chain, n := stubChain(t)
	chain.cfg.DeployBlock = 10
	n.value("eth_blockNumber", "0x32") // this node is at block 50
	asked := uint64(0)
	n.on("eth_getLogs", func(p []json.RawMessage) any { _, asked = logRange(t, p); return []any{} })
	_, covered, err := chain.RuleEvents(context.Background(), 11, 100)
	if err != nil || covered != 50 || asked != 50 {
		t.Fatalf("covered %d asked up to %d err %v, want 50 and 50", covered, asked, err)
	}
	_, covered, err = chain.RuleEvents(context.Background(), 60, 100)
	if err != nil || covered >= 60 {
		t.Fatalf("covered %d err %v: a range wholly above the node's head must report no progress", covered, err)
	}
}

func logNodeChain(t *testing.T) (*RealChain, *stubNode, *stubNode) {
	t.Helper()
	chain, main := stubChain(t)
	logNode := newStubNode(t)
	logNode.value("eth_blockNumber", "0x64")
	cl, _ := rpc.Dial(logNode.srv.URL)
	chain.SetLogClients([]*rpc.Client{cl})
	chain.cfg.DeployBlock = 90
	return chain, main, logNode
}

// The log node answers eth_getLogs (and the head that clamps it) and nothing else: every send, nonce, receipt, gas, simulation and
// other read goes to the main node.
func TestLogRPC_isOnlyForLogQueries_everyOtherCallGoesToTheMainNode(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	b := addr(6)
	logNode.on("eth_getLogs", func([]json.RawMessage) any { return []any{ruleLog(t, chain, b, 95, 0, false)} })
	main.value("eth_getBalance", "0x4563918244f40000")
	ctx := context.Background()
	ev, _, err := chain.RuleEvents(ctx, 90, 100)
	if err != nil || len(ev) != 1 || ev[0].Borrower != b {
		t.Fatalf("events %+v err %v", ev, err)
	}
	if main.calls["eth_getLogs"] != 0 || main.calls["eth_blockNumber"] != 0 {
		t.Errorf("the main node was asked for logs: %v", main.calls)
	}
	g := addr(7)
	reads := []func() error{
		func() error { _, err := chain.Head(ctx); return err },
		func() error { _, err := chain.Loans(ctx, []common.Address{g}); return err },
		func() error { _, err := chain.Params(ctx); return err },
		func() error { _, err := chain.Borrower(ctx, g); return err },
		func() error { _, _, err := chain.Preview(ctx, g, false, usdc(1)); return err },
		func() error { _, err := chain.Simulate(ctx, g, false, usdc(1)); return err },
		func() error { _, err := chain.Send(ctx, g, false, usdc(1)); return err },
		func() error { _, err := chain.Receipt(ctx, common.Hash{1}); return err },
		func() error { _, err := chain.Known(ctx, common.Hash{1}); return err },
		func() error { _, _, err := chain.Nonces(ctx); return err },
		func() error { _, err := chain.Balance(ctx); return err },
		func() error { _, err := chain.CancelNonce(ctx, 7, 0); return err },
	}
	for _, read := range reads {
		_ = read() // some refuse on the stub; each must still stay off the log node
	}
	logNode.mu.Lock()
	defer logNode.mu.Unlock()
	for method := range logNode.calls {
		if method != "eth_getLogs" && method != "eth_blockNumber" {
			t.Errorf("the log node was asked %s", method)
		}
	}
}

// When the log node fails, the main nodes answer the log query; no error holds an address.
func TestLogRPC_fallsBackToTheMainNode_andNoErrorHoldsTheAddress(t *testing.T) {
	chain, main, logNode := logNodeChain(t)
	b := addr(6)
	main.value("eth_blockNumber", "0x64")
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{ruleLog(t, chain, b, 95, 0, false)} })
	logNode.mu.Lock()
	logNode.fail = true
	logNode.mu.Unlock()
	ev, covered, err := chain.RuleEvents(context.Background(), 90, 100)
	if err != nil || len(ev) != 1 || covered != 100 {
		t.Fatalf("events %+v covered %d err %v: the main node did not answer", ev, covered, err)
	}
	main.mu.Lock()
	main.fail = true
	main.mu.Unlock()
	_, _, err = chain.RuleEvents(context.Background(), 90, 100)
	if err == nil || strings.Contains(err.Error(), "127.0.0.1") {
		t.Errorf("error %v", err)
	}
}

// Three different answers: a range refusal shrinks; "extends beyond current head block" (-32602) lowers the end and never reads as
// "no events"; a 429 is a back-off. None of them moves the cursor or counts as an empty list.
func TestLogErrorKinds_rangeRefusalShrinks_pastHeadLowersTheEnd_429IsAnError(t *testing.T) {
	chain, n := stubChain(t)
	chain.cfg.DeployBlock = 10
	n.value("eth_blockNumber", "0x64")
	// Past head: the node refuses any end above 97 with the -32602 text.
	n.on("eth_getLogs", func(p []json.RawMessage) any {
		_, to := logRange(t, p)
		if to > 97 {
			return rpcFail{code: -32602, msg: "block range extends beyond current head block"}
		}
		return []any{}
	})
	_, covered, err := chain.RuleEvents(context.Background(), 11, 100)
	if err != nil || covered != 97 {
		t.Fatalf("covered %d err %v, want the end lowered to 97", covered, err)
	}
	if span := chain.spanOf(chain.clients[0]); span != math.MaxUint64 {
		t.Errorf("a past-head answer shrank the range to %d", span)
	}
	// Always past head: an error, the cursor stays.
	n.on("eth_getLogs", func([]json.RawMessage) any {
		return rpcFail{code: -32602, msg: "block range extends beyond current head block"}
	})
	if _, covered, err := chain.RuleEvents(context.Background(), 11, 100); err == nil || covered >= 11 {
		t.Errorf("covered %d err %v: a past-head refusal must be an error and move nothing", covered, err)
	}
	// 429: an HTTP status. An error, never an empty list, and no shrink.
	n.mu.Lock()
	n.fail = true
	n.mu.Unlock()
	if _, covered, err := chain.RuleEvents(context.Background(), 11, 100); err == nil || covered >= 11 {
		t.Errorf("covered %d err %v after a failing node", covered, err)
	}
	if span := chain.spanOf(chain.clients[0]); span != math.MaxUint64 {
		t.Errorf("a failing node shrank the range to %d", span)
	}
	if rangeLimit(errors.New("x")) || pastHead(errors.New("x")) {
		t.Error("a plain error was classified")
	}
}

// A shrunk range recovers to the configured size after enough full-size queries.
func TestLogRange_recoversAfterARefusal(t *testing.T) {
	chain, _ := stubChain(t)
	cl := chain.clients[0]
	chain.shrink(cl, 10)
	for range growAfter * 20 {
		chain.grow(cl, chain.spanOf(cl))
	}
	if chain.spanOf(cl) <= 1000 {
		t.Errorf("range still %d after many good queries", chain.spanOf(cl))
	}
}
