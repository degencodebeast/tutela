package nodeguard_test

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"tutela/backend/internal/nodeguard"
)

// liveNodes are three real HTTP stub nodes. mode: 0 answers at once, 1 answers after delay (or ends when the caller leaves), 2 never answers (until the caller leaves).
type liveNodes struct {
	urls  []*url.URL
	calls []*atomic.Int32
	mode  []*atomic.Int32
	delay time.Duration
}

func newLiveNodes(t *testing.T, delay time.Duration) *liveNodes {
	t.Helper()
	l := &liveNodes{delay: delay}
	for i := 0; i < 3; i++ {
		calls, mode := &atomic.Int32{}, &atomic.Int32{}
		s := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			calls.Add(1)
			raw, _ := io.ReadAll(r.Body)
			switch mode.Load() {
			case 1:
				select {
				case <-time.After(l.delay):
				case <-r.Context().Done():
					return
				}
			case 2:
				<-r.Context().Done()
				return
			}
			if bytes.Contains(raw, []byte("aggregate3")) || bytes.Contains(raw, []byte("0x82ad56cb")) {
				// A batch is answered by the batch test with its own node; here only single reads are served.
				http.Error(w, "no batch here", http.StatusBadGateway)
				return
			}
			_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":"0x01"}`))
		}))
		t.Cleanup(s.Close)
		u, _ := url.Parse(s.URL)
		l.urls, l.calls, l.mode = append(l.urls, u), append(l.calls, calls), append(l.mode, mode)
	}
	return l
}

func (l *liveNodes) perNode() [3]int32 {
	return [3]int32{l.calls[0].Load(), l.calls[1].Load(), l.calls[2].Load()}
}

func (l *liveNodes) guard(o nodeguard.Options) http.RoundTripper {
	o.Nodes = l.urls
	o.MaxRPS = 50
	return nodeguard.New(http.DefaultTransport, o)
}

func (l *liveNodes) read(ctx context.Context, rt http.RoundTripper) (string, time.Duration) {
	body := `{"jsonrpc":"2.0","id":1,"method":"eth_call","params":[{"to":"0x1111111111111111111111111111111111111111","input":"0xaabbccdd"},"latest"]}`
	req, _ := http.NewRequestWithContext(nodeguard.WithSession(ctx), "POST", l.urls[0].String(), bytes.NewReader([]byte(body)))
	begun := time.Now()
	resp, err := rt.RoundTrip(req)
	if err != nil {
		return "err: " + err.Error(), time.Since(begun)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.Status + " " + strings.TrimSpace(string(b)), time.Since(begun)
}

// A visitor who leaves (the caller's context is cancelled, or its deadline passes) is not a node failure: no node rests, no other node is tried, and the next
// read is answered by the first node.
func TestLeave_aCancelOrADeadline_restsNoNode_andTriesNoOtherNode(t *testing.T) {
	for _, c := range []struct {
		name   string
		cancel bool
		batch  bool
	}{{"cancel", true, false}, {"deadline", false, false}, {"cancel, batching on", true, true}, {"deadline, batching on", false, true}} {
		t.Run(c.name, func(t *testing.T) {
			l := newLiveNodes(t, time.Second)
			for _, m := range l.mode {
				m.Store(1)
			}
			o := nodeguard.Options{}
			if c.batch {
				o.Batch = &nodeguard.BatchOptions{Batchable: func(string, string) bool { return true }}
			}
			rt := l.guard(o)
			var ctx context.Context
			var cancel context.CancelFunc
			if c.cancel {
				ctx, cancel = context.WithTimeout(context.Background(), 8*time.Second)
				go func() { time.Sleep(200 * time.Millisecond); cancel() }()
			} else {
				ctx, cancel = context.WithTimeout(context.Background(), 200*time.Millisecond)
			}
			defer cancel()
			l.read(ctx, rt)
			if got := l.perNode(); got[1] != 0 || got[2] != 0 {
				t.Fatalf("calls per node after one visitor left: %v: no other node may be tried", got)
			}
			for _, m := range l.mode {
				m.Store(0)
			}
			next, cancel2 := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel2()
			out, _ := l.read(next, rt)
			if !strings.Contains(out, `"result"`) {
				t.Fatalf("the next visitor got %q: a node was rested by the one who left", out)
			}
			if got := l.perNode(); got[0] < 2 || got[1] != 0 || got[2] != 0 {
				t.Fatalf("calls per node %v: the next read must be answered by node 1", got)
			}
		})
	}
}

// A hung node 1 (accepts, never answers) is tried for a limit of its own; the read moves to node 2 and the page is good within the page deadline.
func TestLeave_aHungNode1_givesAGoodPageFromNode2_inTime(t *testing.T) {
	for _, batch := range []bool{false, true} {
		name := "single"
		if batch {
			name = "batching on"
		}
		t.Run(name, func(t *testing.T) {
			l := newLiveNodes(t, 0)
			l.mode[0].Store(2)
			o := nodeguard.Options{TryTimeout: 300 * time.Millisecond}
			if batch {
				o.Batch = &nodeguard.BatchOptions{Batchable: func(string, string) bool { return true }}
			}
			rt := l.guard(o)
			ctx, cancel := context.WithTimeout(context.Background(), 8*time.Second)
			defer cancel()
			out, took := l.read(ctx, rt)
			if !strings.Contains(out, `"result"`) || took > 2*time.Second {
				t.Fatalf("the page got %q after %s: node 2 must answer within the page deadline", out, took)
			}
			if got := l.perNode(); got[0] != 1 || got[1] != 1 {
				t.Fatalf("calls per node %v: node 1 once (no retry on a hung node), node 2 once", got)
			}
			// Node 1 now rests: the next read goes straight to node 2.
			out, took = l.read(ctx, rt)
			if !strings.Contains(out, `"result"`) || took > 200*time.Millisecond {
				t.Fatalf("the next read got %q after %s: node 1 must rest", out, took)
			}
		})
	}
}
