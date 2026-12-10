package keeper

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"
)

func TestReadEnv_logRPCList_trimsEachItem_andAnEmptyItemIsAnErrorWithoutTheValue(t *testing.T) {
	get := func(v string) func(string) string {
		return func(k string) string { return map[string]string{KeyFileVar: "/k", LogRPCVar: v}[k] }
	}
	e, err := ReadEnv(get(" http://a.invalid/k1 , http://b.invalid/k2 "))
	if err != nil || len(e.LogRPCURLs) != 2 || e.LogRPCURLs[0] != "http://a.invalid/k1" || e.LogRPCURLs[1] != "http://b.invalid/k2" {
		t.Fatalf("%+v %v", e.LogRPCURLs, err)
	}
	secrets := strings.Join(e.Secrets(), "|")
	if !strings.Contains(secrets, "http://a.invalid/k1") || !strings.Contains(secrets, "http://b.invalid/k2") || strings.Contains(secrets, "k1 , ") {
		t.Errorf("each address alone must be a secret: %v", e.Secrets())
	}
	for _, bad := range []string{"http://a.invalid/secret1,", ",http://a.invalid/secret1", "http://a.invalid/secret1, ,http://b.invalid"} {
		_, err := ReadEnv(get(bad))
		if err == nil || strings.Contains(err.Error(), "secret1") {
			t.Errorf("%q: err %v", bad, err)
		}
	}
}

func twoLogNodes(t *testing.T) (*RealChain, *stubNode, *stubNode, *stubNode) {
	t.Helper()
	chain, main := stubChain(t)
	chain.cfg.DeployBlock = 90
	var nodes []*stubNode
	var cls []*rpc.Client
	for range 2 {
		n := newStubNode(t)
		n.value("eth_blockNumber", "0x64")
		cl, _ := rpc.Dial(n.srv.URL)
		nodes, cls = append(nodes, n), append(cls, cl)
	}
	chain.SetLogClients(cls)
	main.value("eth_blockNumber", "0x64")
	return chain, main, nodes[0], nodes[1]
}

// Node 1 refuses, node 2 answers: main gets no log query, and a later head read still uses main.
func TestLogList_firstRefuses_secondAnswers_mainGetsNoLogQuery(t *testing.T) {
	chain, main, n1, n2 := twoLogNodes(t)
	n1.on("eth_getLogs", func([]json.RawMessage) any { return rpcFail{code: -32000, msg: "refused"} })
	n2.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	_, cov, err := chain.RuleEvents(context.Background(), 90, 100)
	if err != nil || cov != 100 {
		t.Fatalf("covered %d err %v", cov, err)
	}
	if main.calls["eth_getLogs"] != 0 || main.calls["eth_blockNumber"] != 0 {
		t.Errorf("main was asked a log query: %v", main.calls)
	}
	before := main.calls["eth_getBlockByNumber"]
	if _, err := chain.Head(context.Background()); err != nil || main.calls["eth_getBlockByNumber"] != before+1 {
		t.Errorf("the head read left the main node: %v", err)
	}
}

// Two hung log nodes add no more delay than one hung node does now (one bound in all), then main answers.
func TestLogList_twoHungNodes_addNoMoreDelayThanOne(t *testing.T) {
	chain, main, n1, n2 := twoLogNodes(t)
	chain.logTimeout = 400 * time.Millisecond
	release := make(chan struct{})
	t.Cleanup(func() { close(release) })
	hang := func([]json.RawMessage) any { <-release; return "0x64" }
	n1.on("eth_blockNumber", hang)
	n2.on("eth_blockNumber", hang)
	main.on("eth_getLogs", func([]json.RawMessage) any { return []any{} })
	start := time.Now()
	_, cov, err := chain.RuleEvents(context.Background(), 90, 100)
	took := time.Since(start)
	if err != nil || cov != 100 {
		t.Fatalf("covered %d err %v", cov, err)
	}
	if took > 600*time.Millisecond {
		t.Errorf("two hung log nodes took %s; one bound is 400 ms", took)
	}
}

// A good log node is left in the list while it is down: main at a 10-block range is not the normal log path.
func TestLogList_mainAtATenBlockRange_isNotTheNormalPathWhileALogNodeIsListed(t *testing.T) {
	chain, main, n1, n2 := twoLogNodes(t)
	for _, n := range []*stubNode{n1, n2} {
		n.on("eth_getLogs", func([]json.RawMessage) any { return rpcFail{code: -32000, msg: "down"} })
	}
	main.value("eth_blockNumber", hexutil.EncodeUint64(1000))
	asked := 0
	main.on("eth_getLogs", func(p []json.RawMessage) any {
		asked++
		from, to := logRange(t, p)
		if to-from+1 > 10 {
			return rpcFail{code: -32701, msg: "exceed maximum block range"}
		}
		return []any{}
	})
	clock := time.Unix(1, 0)
	chain.now = func() time.Time { return clock }
	ctx := context.Background()
	_, _, _ = chain.RuleEvents(ctx, 900, 1000) // the first try meets the limit
	before := asked
	var errs int
	for range 5 {
		clock = clock.Add(10 * time.Second) // one scan interval or so; the log nodes are still down
		if _, _, err := chain.RuleEvents(ctx, 900, 1000); err != nil {
			errs++
		}
	}
	if asked-before > 0 || errs != 5 {
		t.Errorf("main was asked %d more log queries (errors %d): a 10-block main became the normal path", asked-before, errs)
	}
}

// A healthy node at a range that is not far too small is never skipped, however far the cursor is from the head: 30 days of blocks,
// a node that serves 10,000 blocks and a configured range of 100,000. The scan goes on from the cursor.
func TestHealthyNode_isNotSkippedForALongCatchUp(t *testing.T) {
	chain, n := stubChain(t)
	chain.cfg.DeployBlock = 90
	head := uint64(90 + 13_000_000)
	n.value("eth_blockNumber", hexutil.EncodeUint64(head))
	n.on("eth_getLogs", func(p []json.RawMessage) any {
		from, to := logRange(t, p)
		if to-from+1 > 10_000 {
			return rpcFail{code: -32701, msg: "exceed maximum block range"}
		}
		return []any{}
	})
	from := uint64(90)
	for calls := 0; from <= head; calls++ {
		if calls > 5000 {
			t.Fatal("no end")
		}
		_, cov, err := chain.RuleEvents(context.Background(), from, min(from+99_999, head))
		if err != nil {
			t.Fatalf("at block %d of %d: %v", from, head, err)
		}
		from = cov + 1
	}
}
