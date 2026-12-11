package main

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"net/url"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"tutela/backend/internal/config"
	"tutela/backend/internal/nodeguard"
)

// The log index and the main client use the same node address: they share that node's ONE bucket, so together they stay inside its rate.
func TestLogIndexAndGuard_ofOneAddress_shareOneBucket(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", "25")
	var mu sync.Mutex
	var arrivals []time.Time
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		arrivals = append(arrivals, time.Now())
		mu.Unlock()
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":1,"result":"0x10"}`))
	}))
	defer stub.Close()
	pacers := nodeguard.NewRegistry(nodeguard.DefaultBurst, 20*time.Second)
	client, err := newRPCClient(context.Background(), []string{stub.URL}, config.Config{}, pacers)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	logNode, err := dialLogNode(context.Background(), stub.URL, pacers)
	if err != nil {
		t.Fatal(err)
	}
	var wg sync.WaitGroup
	for i := 0; i < 25; i++ {
		wg.Add(2)
		go func() {
			defer wg.Done()
			var out string
			if err := client.CallContext(context.Background(), &out, "eth_blockNumber"); err != nil {
				t.Errorf("main client: %v", err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, err := logNode.BlockNumber(context.Background()); err != nil {
				t.Errorf("log node: %v", err)
			}
		}()
	}
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	sort.Slice(arrivals, func(i, j int) bool { return arrivals[i].Before(arrivals[j]) })
	// eth_blockNumber is shared by the guard's in-flight sharing, so count what reached the node, and compare windows with the rate of 25 a second and a burst of 4.
	worst := 0
	for i := range arrivals {
		in := 0
		for j := i; j < len(arrivals) && arrivals[j].Sub(arrivals[i]) < 200*time.Millisecond; j++ {
			in++
		}
		worst = max(worst, in)
	}
	if worst > 4+5+1 { // burst + 25/s x 0.2 s + one for timer rounding
		t.Fatalf("%d requests within 200 ms from the main client and the log node of one address: they do not share a bucket", worst)
	}
	if len(arrivals) < 26 {
		t.Fatalf("only %d requests reached the node: the test needs the log node's traffic too (%s)", len(arrivals), strings.Repeat("-", 1))
	}
}

func TestNewRPCClient_aBadRateRefusesTheStart_withoutTheAddress(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", "10,abc")
	_, err := newRPCClient(context.Background(), []string{"http://secret-node.example/KEY99", "http://other.example/KEY98"}, config.Config{}, nodeguard.NewRegistry(0, 0))
	if err == nil || strings.Contains(err.Error(), "KEY9") || strings.Contains(err.Error(), "secret-node") {
		t.Fatalf("a bad rate must refuse the start with no address in the message: %v", err)
	}
}

// The log index runs with a feed context: its reads through the guard (the main node, also a node of the server list) go before the page reads in that node's bucket.
func TestLogIndexContext_goesBeforePageReads_throughTheGuardedClient(t *testing.T) {
	t.Setenv("TUTELA_SERVER_RPC_MAX_RPS", "20")
	var mu sync.Mutex
	var order []string
	stub := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var req struct {
			ID     json.RawMessage   `json:"id"`
			Params []json.RawMessage `json:"params"`
		}
		_ = json.NewDecoder(r.Body).Decode(&req)
		var c struct{ To string }
		_ = json.Unmarshal(req.Params[0], &c)
		mu.Lock()
		order = append(order, c.To[len(c.To)-2:])
		mu.Unlock()
		_, _ = w.Write([]byte(`{"jsonrpc":"2.0","id":` + string(req.ID) + `,"result":"0x10"}`))
	}))
	defer stub.Close()
	pacers := nodeguard.NewRegistry(1, 20*time.Second)
	client, err := newRPCClient(context.Background(), []string{stub.URL}, config.Config{}, pacers)
	if err != nil {
		t.Fatal(err)
	}
	defer client.Close()
	u, _ := url.Parse(stub.URL)
	// eth_call is a read: the guard paces it. The target (the last two digits) says who asked.
	call := func(ctx context.Context, who string) {
		var out string
		_ = client.CallContext(ctx, &out, "eth_call", map[string]string{"to": "0x00000000000000000000000000000000000000" + who, "input": "0x01020304"}, "latest")
	}
	call(context.Background(), "01") // takes the only token
	var wg sync.WaitGroup
	for k := 0; k < 3; k++ {
		wg.Add(1)
		go func() { defer wg.Done(); call(context.Background(), "0"+string(rune('2'+k))) }()
		for pacers.Waiting(u) < k+1 {
			time.Sleep(time.Millisecond)
		}
	}
	wg.Add(1)
	go func() { defer wg.Done(); call(nodeguard.WithFeed(context.Background()), "99") }()
	for pacers.Waiting(u) < 4 {
		time.Sleep(time.Millisecond)
	}
	wg.Wait()
	mu.Lock()
	defer mu.Unlock()
	if got := strings.Join(order, ","); got != "01,99,02,03,04" {
		t.Fatalf("order of arrival %s: the log index's read must go before the page reads", got)
	}
}
