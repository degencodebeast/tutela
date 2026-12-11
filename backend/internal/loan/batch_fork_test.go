package loan_test

import (
	"bytes"
	"context"
	"io"
	"math/big"
	"net/http"
	"reflect"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/forktest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/nodeguard"
)

// countMulticalls counts the requests that go to Multicall3: the proof that batching ran, not only that the answers agree.
type countMulticalls struct {
	next  http.RoundTripper
	calls atomic.Int64
	total atomic.Int64
}

func (c *countMulticalls) RoundTrip(req *http.Request) (*http.Response, error) {
	body, _ := io.ReadAll(req.Body)
	req.Body = io.NopCloser(bytes.NewReader(body))
	c.total.Add(1)
	if strings.Contains(strings.ToLower(string(body)), strings.ToLower(nodeguard.Multicall3)) {
		c.calls.Add(1)
	}
	return c.next.RoundTrip(req)
}

// Batched and unbatched reads give the same answers at one block (on the fork a block is made only when a transaction is sent, so both readers see the same
// state). The batched reader goes through Multicall3 (it has code on Base, so it has code on the fork), and the test proves it did by counting the requests to it.
func TestBatchedReads_equalUnbatchedReads_atOneBlock_onFork(t *testing.T) {
	ctx := context.Background()
	client, cfg := forktest.Setup(t)
	borrower, err := fork.StageLoan(ctx, client, forktest.RepoRoot(), cfg, forktest.FreshAddress(t), fork.StagedHealthFactor)
	if err != nil {
		t.Fatalf("stage loan: %v", err)
	}
	if err := fork.ArmGuard(ctx, client, cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
		t.Fatalf("arm: %v", err)
	}
	url, err := forktest.ForkRPC()
	if err != nil {
		t.Fatal(err)
	}
	counter := &countMulticalls{next: http.DefaultTransport}
	guarded := nodeguard.New(counter, nodeguard.Options{Batch: &nodeguard.BatchOptions{Batchable: loan.NewBatchable(cfg.GuardABI)}})
	batchedClient, err := rpc.DialOptions(ctx, url, rpc.WithHTTPClient(&http.Client{Transport: guarded}))
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(batchedClient.Close)
	plain, batched := loan.NewReader(client, cfg), loan.NewReader(batchedClient, cfg)

	pg, err := plain.ReadPageGuard(ctx, borrower)
	if err != nil {
		t.Fatal(err)
	}
	bg, err := batched.ReadPageGuard(ctx, borrower)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(pg, bg) {
		t.Errorf("guard read differs:\nplain   %+v\nbatched %+v", pg, bg)
	}
	one, two := big.NewInt(1_150_000_000_000_000_000), big.NewInt(1_250_000_000_000_000_000)
	pe, err := plain.ReadEstimate(ctx, borrower, 5, one, two, nil)
	if err != nil {
		t.Fatal(err)
	}
	be, err := batched.ReadEstimate(ctx, borrower, 5, one, two, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(pe, be) {
		t.Errorf("estimate differs:\nplain   %+v\nbatched %+v", pe, be)
	}
	pa, err := plain.ReadBorrowAfter(ctx, borrower, big.NewInt(1), nil)
	if err != nil {
		t.Fatal(err)
	}
	ba, err := batched.ReadBorrowAfter(ctx, borrower, big.NewInt(1), nil)
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(pa, ba) {
		t.Errorf("borrow check differs:\nplain   %+v\nbatched %+v", pa, ba)
	}
	if counter.calls.Load() == 0 {
		t.Fatal("no request went to Multicall3: the test compared two unbatched reads")
	}
	t.Logf("batched reads made %d requests, %d of them to Multicall3", counter.total.Load(), counter.calls.Load())
}
