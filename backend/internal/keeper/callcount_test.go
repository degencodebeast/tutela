package keeper

import (
	"context"
	"encoding/json"
	"math/big"
	"sort"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"
)

// Compute units per call (the provider's table for the plan in use; the stub only counts calls).
var computeUnits = map[string]int{
	"eth_chainId": 0, "eth_blockNumber": 10, "eth_feeHistory": 10, "eth_maxPriorityFeePerGas": 10,
	"eth_getBlockByNumber": 20, "eth_getBalance": 20, "eth_estimateGas": 20, "eth_gasPrice": 20, "eth_getCode": 20,
	"eth_getTransactionByHash": 20, "eth_getTransactionCount": 20, "eth_getTransactionReceipt": 20,
	"eth_call": 26, "eth_sendRawTransaction": 40, "eth_getLogs": 60,
}

func snapshot(n *stubNode) map[string]int {
	n.mu.Lock()
	defer n.mu.Unlock()
	out := map[string]int{}
	for m, c := range n.calls {
		out[m] = c
	}
	return out
}

// perCycle prints and returns the calls per cycle by method for one node, from two snapshots.
func perCycle(t *testing.T, label string, before, after map[string]int, cycles int) (calls map[string]float64, cu float64) {
	t.Helper()
	calls = map[string]float64{}
	var methods []string
	for m := range after {
		if after[m] > before[m] {
			methods = append(methods, m)
		}
	}
	sort.Strings(methods)
	var parts []string
	for _, m := range methods {
		per := float64(after[m]-before[m]) / float64(cycles)
		calls[m] = per
		cu += per * float64(computeUnits[m])
		parts = append(parts, m+" "+strings.TrimRight(strings.TrimRight(hexFloat(per), "0"), "."))
	}
	t.Logf("%-34s per cycle: %s = %.1f CU, %.2fM CU a day at 1 s", label, strings.Join(parts, ", "), cu, cu*86400/1e6)
	return
}

func hexFloat(f float64) string { return strings.TrimSpace(strings.Replace(floatStr(f), "e", "e", 1)) }
func floatStr(f float64) string {
	b, _ := json.Marshal(f)
	return string(b)
}

// The calls one cycle makes, counted by method and node at the 1 s poll with a new block every cycle: idle (no loan) and with one
// watched loan above its trigger. Main node, backup node and a log node are stubs.
func TestCallCounts_perCycle_byMethodAndNode(t *testing.T) {
	for _, withLoan := range []bool{false, true} {
		for _, withLogNode := range []bool{true, false} {
			name := map[bool]string{false: "idle", true: "one loan"}[withLoan] + map[bool]string{true: ", log node", false: ", no log node"}[withLogNode]
			chain, main := stubChain(t)
			backup := scriptedNode(t)
			bcl, _ := rpc.Dial(backup.srv.URL)
			chain.clients = append(chain.clients, bcl)
			chain.cfg.DeployBlock = 90
			var head atomic.Uint64
			head.Store(100)
			header := func([]json.RawMessage) any {
				n := head.Add(1)
				return map[string]any{
					"number": hexutil.EncodeUint64(n), "hash": "0x" + strings.Repeat("11", 32), "parentHash": "0x" + strings.Repeat("22", 32), "timestamp": hexutil.EncodeUint64(0x1000 + n),
					"baseFeePerGas": "0x4c4b40", "gasLimit": "0x1c9c380", "gasUsed": "0x0", "miner": "0x" + strings.Repeat("00", 20),
					"stateRoot": "0x" + strings.Repeat("00", 32), "transactionsRoot": "0x" + strings.Repeat("00", 32), "receiptsRoot": "0x" + strings.Repeat("00", 32),
					"logsBloom": "0x" + strings.Repeat("00", 256), "difficulty": "0x0", "extraData": "0x", "sha3Uncles": "0x" + strings.Repeat("00", 32),
					"nonce": "0x0000000000000000", "mixHash": "0x" + strings.Repeat("00", 32),
				}
			}
			number := func([]json.RawMessage) any { return hexutil.EncodeUint64(head.Load()) }
			logs := func([]json.RawMessage) any {
				if withLoan {
					return []any{ruleLog(t, chain, addr(9), 95, 0, false)}
				}
				return []any{}
			}
			main.on("eth_getBlockByNumber", header)
			main.on("eth_blockNumber", number)
			main.on("eth_getLogs", logs)
			main.value("eth_getBalance", "0x4563918244f40000")
			packed, err := multicallABI.Methods["aggregate3"].Outputs.Pack([]result3{{}, {}})
			if err != nil {
				t.Fatal(err)
			}
			main.on("eth_call", oracleAnd(big.NewInt(1e9), func([]json.RawMessage) any { return hexutil.Encode(packed) }))
			var logNode *stubNode
			if withLogNode {
				logNode = newStubNode(t)
				logNode.on("eth_blockNumber", number)
				logNode.on("eth_getLogs", logs)
				cl, _ := rpc.Dial(logNode.srv.URL)
				chain.SetLogClients([]*rpc.Client{cl})
			}
			clock := time.Unix(5_000_000, 0)
			set := DefaultSettings() // ScanEvery 5 s: the logs are read every fifth cycle
			k := New(chain, set, nil, &recBeats{}, nil)
			k.now = func() time.Time { return clock }
			ctx := context.Background()
			for range 3 { // warm up: the first scan, the first balance read
				clock = clock.Add(time.Second)
				if err := k.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			bm, bb := snapshot(main), snapshot(backup)
			var bl map[string]int
			if logNode != nil {
				bl = snapshot(logNode)
			}
			const cycles = 120 // two minutes: two balance reads
			for range cycles {
				clock = clock.Add(time.Second)
				if err := k.Tick(ctx); err != nil {
					t.Fatal(err)
				}
			}
			t.Logf("--- %s", name)
			_, mainCU := perCycle(t, "main node", bm, snapshot(main), cycles)
			if logNode != nil {
				_, logCU := perCycle(t, "log node", bl, snapshot(logNode), cycles)
				t.Logf("%-34s total %.1f CU a cycle", "", mainCU+logCU)
			}
			if _, backupCU := perCycle(t, "backup node", bb, snapshot(backup), cycles); backupCU != 0 {
				t.Errorf("%s: the backup node was used while the main node answered", name)
			}
			after := snapshot(main)
			if after["eth_sendRawTransaction"] != 0 {
				t.Errorf("%s: a send", name)
			}
			if logNode != nil {
				if got := float64(snapshot(main)["eth_getLogs"]-bm["eth_getLogs"]) / cycles; got != 0 {
					t.Errorf("%s: the main node answered logs while the log node was up", name)
				}
			}
		}
	}
}
