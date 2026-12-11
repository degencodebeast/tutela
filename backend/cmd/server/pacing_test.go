package main

import (
	"context"
	"net/http"
	"net/http/httptest"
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
