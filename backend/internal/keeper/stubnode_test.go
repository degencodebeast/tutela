package keeper

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"sync"
	"testing"
)

// stubNode is a local JSON-RPC node scripted per method. A method it has no answer for gets a JSON-RPC error.
// rpcFail is what a scripted answer returns to make the node answer a JSON-RPC error.
type rpcFail struct {
	code int
	msg  string
}

type stubNode struct {
	mu             sync.Mutex
	answers        map[string]func(params []json.RawMessage) any
	calls          map[string]int
	raw            []string // raw transactions sent
	fail           bool     // answer every request with HTTP 500
	loseSendAnswer bool     // eth_sendRawTransaction is recorded (the node keeps it) and the answer is an HTTP 502
	srv            *httptest.Server
}

func newStubNode(t *testing.T) *stubNode {
	n := &stubNode{answers: map[string]func([]json.RawMessage) any{}, calls: map[string]int{}}
	n.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Method string            `json:"method"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		n.mu.Lock()
		defer n.mu.Unlock()
		n.calls[req.Method]++
		if n.fail {
			w.WriteHeader(500)
			return
		}
		if req.Method == "eth_sendRawTransaction" {
			var raw string
			_ = json.Unmarshal(req.Params[0], &raw)
			n.raw = append(n.raw, raw)
			if n.loseSendAnswer {
				w.WriteHeader(http.StatusBadGateway)
				return
			}
		}
		f, ok := n.answers[req.Method]
		if !ok {
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"error":{"code":-32601,"message":"method not scripted"}}`))
			return
		}
		out := f(req.Params)
		if fail, ok := out.(rpcFail); ok {
			_, _ = fmt.Fprintf(w, `{"jsonrpc":"2.0","id":%s,"error":{"code":%d,"message":%q}}`, req.ID, fail.code, fail.msg)
			return
		}
		res, _ := json.Marshal(out)
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":` + string(res) + `}`))
	}))
	t.Cleanup(n.srv.Close)
	return n
}

func (n *stubNode) on(method string, f func([]json.RawMessage) any) { n.answers[method] = f }
func (n *stubNode) value(method string, v any) {
	n.on(method, func([]json.RawMessage) any { return v })
}
