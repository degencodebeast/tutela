package nodeguard

import (
	"bytes"
	"context"
	"encoding/hex"
	"encoding/json"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
)

// Multicall3 is the batching contract: the same address on every chain it is deployed on, Base included. One eth_call to its aggregate3 runs many read calls
// at ONE block (the call is evaluated once, at one state), and with allowFailure set per call, one that reverts does not fail the others.
const Multicall3 = "0xcA11bde05977b3631167028862bE2a173976CA11"

const multicallABIJSON = `[{"type":"function","name":"aggregate3","stateMutability":"payable",
 "inputs":[{"name":"calls","type":"tuple[]","components":[{"name":"target","type":"address"},{"name":"allowFailure","type":"bool"},{"name":"callData","type":"bytes"}]}],
 "outputs":[{"name":"returnData","type":"tuple[]","components":[{"name":"success","type":"bool"},{"name":"returnData","type":"bytes"}]}]}]`

var multicallABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(multicallABIJSON))
	if err != nil {
		panic(err)
	}
	return a
}()

// BatchOptions turn batching on. Reads that arrive within Window of each other, for the same node, are sent as one aggregate3 call. A call is batched only
// when Batchable says it is a plain read (a view that does not depend on who asks) and it is a bare eth_call at "latest" or at one block number: no from, value,
// gas or state override. Calls at different block tags never share a batch.
// Any failure of the batch itself (the contract is missing, the node refuses, the answer does not decode) sends each call on its own, as if there were no batch, and
// switches batching off for OffFor.
type BatchOptions struct {
	Window    time.Duration
	Max       int
	OffFor    time.Duration
	Batchable func(to, input string) bool
}

type batchItem struct {
	to   common.Address
	data []byte
	id   json.RawMessage
	req  *http.Request
	body []byte
	ctx  context.Context
	done chan batchResult
}

type batchResult struct {
	status int
	body   []byte
	err    error
}

type batchQueue struct {
	mu    sync.Mutex
	items []*batchItem
	timer *time.Timer
}

// batchable reports whether this parsed request may join a batch, and the call it holds.
func (g *guard) batchable(p parsed) (to common.Address, data []byte, block string, ok bool) {
	b := g.o.Batch
	if b == nil || b.Batchable == nil || p.batch || p.items[0].Method != "eth_call" || len(p.items[0].Params) != 2 {
		return to, nil, "", false
	}
	block, ok = batchBlock(p.items[0].Params[1])
	if !ok {
		return to, nil, "", false
	}
	var raw map[string]json.RawMessage
	if json.Unmarshal(p.items[0].Params[0], &raw) != nil {
		return to, nil, "", false
	}
	var target, input string
	for k, v := range raw {
		switch k {
		case "to":
			_ = json.Unmarshal(v, &target)
		case "input", "data":
			var s string
			_ = json.Unmarshal(v, &s)
			if input != "" && input != s {
				return to, nil, "", false
			}
			input = s
		case "from":
			// The client always sends a from; the zero address is "nobody asks". Any other sender is a call that depends on who asks: not batched.
			var from string
			if json.Unmarshal(v, &from) != nil || (from != "" && !strings.EqualFold(from, "0x0000000000000000000000000000000000000000")) {
				return to, nil, "", false
			}
		default:
			return to, nil, "", false // value, gas, gasPrice, ...: a call that depends on a state is not batched
		}
	}
	if !common.IsHexAddress(target) || !strings.HasPrefix(strings.ToLower(input), "0x") || len(input) < 10 {
		return to, nil, "", false
	}
	if !b.Batchable(strings.ToLower(target), strings.ToLower(input)) {
		return to, nil, "", false
	}
	data, err := hex.DecodeString(strings.TrimPrefix(strings.ToLower(input), "0x"))
	if err != nil {
		return to, nil, "", false
	}
	return common.HexToAddress(target), data, block, true
}

// batchBlock is the block tag of a call that may join a batch: "latest", or one block number (a read that asks every call at one block). The batch is
// made at that tag, and only calls with the same tag share it.
func batchBlock(raw json.RawMessage) (string, bool) {
	var block string
	if json.Unmarshal(raw, &block) != nil {
		return "", false
	}
	if block == "latest" {
		return block, true
	}
	digits, ok := strings.CutPrefix(block, "0x")
	if !ok || digits == "" || len(digits) > 16 || strings.Trim(digits, "0123456789abcdefABCDEF") != "" {
		return "", false
	}
	return strings.ToLower(block), true
}

// batchOff says whether batching is switched off after a batch failed.
func (g *guard) batchOff() bool {
	g.mu.Lock()
	defer g.mu.Unlock()
	return g.o.Now().Before(g.batchOffUntil)
}

// sendBatched sends one read call through the batch of its node, or on its own when it cannot be batched.
func (g *guard) sendBatched(ctx context.Context, req *http.Request, body []byte, p parsed) (int, []byte, error) {
	to, data, block, ok := g.batchable(p)
	if !ok || g.batchOff() {
		return g.send(ctx, req, body)
	}
	node, _ := g.pick(ctx, false)
	item := &batchItem{to: to, data: data, id: p.items[0].ID, req: req, body: body, ctx: ctx, done: make(chan batchResult, 1)}
	q := g.queue(batchKey{node, block})
	q.mu.Lock()
	q.items = append(q.items, item)
	switch {
	case len(q.items) >= g.o.Batch.Max:
		items := q.items
		q.items = nil
		if q.timer != nil {
			q.timer.Stop()
			q.timer = nil
		}
		q.mu.Unlock()
		go g.flush(context.WithoutCancel(ctx), node, block, items)
	case q.timer == nil:
		q.timer = time.AfterFunc(g.o.Batch.Window, func() {
			q.mu.Lock()
			items := q.items
			q.items, q.timer = nil, nil
			q.mu.Unlock()
			g.flush(context.WithoutCancel(ctx), node, block, items)
		})
		q.mu.Unlock()
	default:
		q.mu.Unlock()
	}
	select {
	case r := <-item.done:
		if sess, _ := ctx.Value(sessionKey).(*session); sess != nil && r.err == nil && r.status < 500 && r.status != http.StatusTooManyRequests {
			sess.mu.Lock()
			sess.ok = true // the read has an answer from its node: it stays there
			sess.mu.Unlock()
		}
		return r.status, r.body, r.err
	case <-ctx.Done():
		return 0, nil, ctx.Err()
	}
}

// batchKey: one batch is for one node and one block tag.
type batchKey struct {
	node  int
	block string
}

func (g *guard) queue(k batchKey) *batchQueue {
	g.mu.Lock()
	defer g.mu.Unlock()
	if g.queues == nil {
		g.queues = map[batchKey]*batchQueue{}
	}
	q := g.queues[k]
	if q == nil {
		q = &batchQueue{}
		g.queues[k] = q
	}
	return q
}

// batchOutcome says how an aggregate3 call ended, for the node list and for the batching switch.
type batchOutcome int

const (
	batchOK       batchOutcome = iota
	batchSkipped               // the node rests: it was not asked. Says nothing about the node or about batching.
	batchNodeFail              // the node was asked and failed (an error, a timeout, a 5xx, a 429): the node-list rules apply, batching stays on
	batchNoSlot                // no request slot came in time: the reads of the batch fail at once with ErrNoSlot; the batch is never split into single calls
	batchBroken                // the node answered but the Multicall3 call itself is wrong (no contract, a revert, a bad answer): batching is switched off for a while
)

// flush sends the collected calls as one aggregate3 and gives each its own answer. A batch that does not work sends each call alone, and the node-list rules
// apply to a failing node exactly as for a single call: a node that was really asked and failed rests and the reads move to the next node. Only a broken
// Multicall3 call (not a 429, a 5xx or a resting node) switches batching off.
func (g *guard) flush(ctx context.Context, node int, block string, items []*batchItem) {
	if len(items) == 0 {
		return
	}
	if len(items) == 1 { // nothing to batch with: the call goes as it is
		it := items[0]
		s, b, err := g.send(it.ctx, it.req, it.body)
		it.done <- batchResult{s, b, err}
		return
	}
	var alone []*batchItem // reads that cannot go in the batch any more: they go alone, with the node choice of an unbatched read
	tried := map[int]bool{node: true}
	results, outcome := g.sendMulticall(ctx, items, node, block)
	if outcome == batchNoSlot {
		for _, it := range items {
			it.done <- batchResult{0, nil, ErrNoSlot}
		}
		return
	}
	for outcome == batchNodeFail && len(g.state) > 1 {
		// A node that was really asked and failed rests, and the batch is made again on the next node. A read that already has an answer from the failed node
		// cannot move (nothing from two nodes is mixed in one read): it goes alone.
		g.rest(node)
		next := g.nextNode(tried)
		if next < 0 {
			break
		}
		var movable []*batchItem
		for _, it := range items {
			sess, _ := it.ctx.Value(sessionKey).(*session)
			if sess == nil {
				movable = append(movable, it)
				continue
			}
			sess.mu.Lock()
			if sess.ok {
				alone = append(alone, it)
			} else {
				sess.node, sess.set = next, true
				movable = append(movable, it)
			}
			sess.mu.Unlock()
		}
		if len(movable) < 2 {
			alone = append(alone, movable...)
			items, results, outcome = nil, nil, batchSkipped
			break
		}
		items, node = movable, next
		tried[next] = true
		results, outcome = g.sendMulticall(ctx, items, node, block)
	}
	if outcome == batchNoSlot {
		for _, it := range items {
			it.done <- batchResult{0, nil, ErrNoSlot}
		}
		items, outcome = nil, batchSkipped
	}
	if outcome == batchOK {
		for i, it := range items {
			it.done <- batchResult{http.StatusOK, results[i], nil}
		}
	} else {
		if outcome == batchBroken {
			g.mu.Lock()
			g.batchOffUntil = g.o.Now().Add(g.o.Batch.OffFor)
			g.mu.Unlock()
		}
		alone = append(alone, items...)
	}
	items = alone
	var wg sync.WaitGroup
	for _, it := range items {
		wg.Add(1)
		go func() {
			defer wg.Done()
			s, b, err := g.send(it.ctx, it.req, it.body) // alone, with the node choice and the move to another node of an unbatched read
			it.done <- batchResult{s, b, err}
		}()
	}
	wg.Wait()
}

type multicallCall struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}

type multicallResult struct {
	Success    bool
	ReturnData []byte
}

// batchTimeout bounds the batch's own request: it belongs to no caller, so no caller's cancel or deadline can fail it.
const batchTimeout = 10 * time.Second

// sendMulticall makes the one aggregate3 call, on a request of its own (not any caller's).
func (g *guard) sendMulticall(ctx context.Context, items []*batchItem, node int, block string) ([][]byte, batchOutcome) {
	calls := make([]multicallCall, len(items))
	for i, it := range items {
		calls[i] = multicallCall{Target: it.to, AllowFailure: true, CallData: it.data}
	}
	input, err := multicallABI.Pack("aggregate3", calls)
	if err != nil {
		return nil, batchBroken
	}
	payload, _ := json.Marshal(map[string]any{
		"jsonrpc": "2.0", "id": 1, "method": "eth_call",
		"params": []any{map[string]string{"to": Multicall3, "input": "0x" + hex.EncodeToString(input)}, block},
	})
	bctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), batchTimeout)
	defer cancel()
	req, err := http.NewRequestWithContext(bctx, http.MethodPost, items[0].req.URL.String(), bytes.NewReader(payload))
	if err != nil {
		return nil, batchBroken
	}
	req.Header = items[0].req.Header.Clone()
	status, out, err, asked := g.sendOnAsked(bctx, req, payload, node, false)
	switch {
	case !asked && err != nil: // the pacer gave no slot
		return nil, batchNoSlot
	case !asked:
		return nil, batchSkipped
	case err != nil || status >= 500 || status == http.StatusTooManyRequests:
		return nil, batchNodeFail
	case status != http.StatusOK:
		return nil, batchBroken
	}
	var resp struct {
		Result string `json:"result"`
		Error  *struct {
			Code    int    `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	if json.Unmarshal(bytes.TrimSpace(out), &resp) != nil {
		return nil, batchBroken
	}
	if resp.Error != nil {
		if isLimitError(resp.Error.Code, resp.Error.Message) {
			g.rateLimited(node, 0) // the node's own limit in a JSON-RPC answer: the 429 window, like an HTTP 429
			return nil, batchNodeFail
		}
		if block != "latest" {
			return nil, batchNodeFail // at a block number, an error is most often a node behind that block ("header not found"): try the next node
		}
		return nil, batchBroken
	}
	raw, err := hex.DecodeString(strings.TrimPrefix(resp.Result, "0x"))
	if err != nil || len(raw) == 0 {
		return nil, batchBroken // no Multicall3 contract answers with empty data
	}
	decoded, err := multicallABI.Unpack("aggregate3", raw)
	if err != nil || len(decoded) != 1 {
		return nil, batchBroken
	}
	results := abi.ConvertType(decoded[0], new([]multicallResult)).(*[]multicallResult)
	if len(*results) != len(items) {
		return nil, batchBroken
	}
	answers := make([][]byte, len(items))
	for i, r := range *results {
		var b []byte
		if r.Success {
			b, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": json.RawMessage(items[i].id), "result": "0x" + hex.EncodeToString(r.ReturnData)})
		} else {
			// The answer a node gives for a call that reverted: code 3, "execution reverted", the revert data.
			b, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": json.RawMessage(items[i].id),
				"error": map[string]any{"code": 3, "message": "execution reverted", "data": "0x" + hex.EncodeToString(r.ReturnData)}})
		}
		answers[i] = b
	}
	return answers, batchOK
}
