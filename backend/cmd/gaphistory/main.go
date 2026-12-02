// Command gaphistory rebuilds the worst overnight gap per stock from public Base chain data. It only reads.
// The RPC address comes from BASE_RPC_URL and is never printed. Any RPC error stops the run: nothing is retried.
//
//	go run ./cmd/gaphistory -out internal/gap/gap-history.json   write the pinned result
//	go run ./cmd/gaphistory -check internal/gap/gap-history.json rebuild and compare bytes (exit 1 on a difference)
//	-to-latest                                                    end the window at the latest block (a labelled refresh)
package main

import (
	"bytes"
	"context"
	"errors"
	"flag"
	"fmt"
	"math/big"
	"os"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/gaphistory"
	"tutela/backend/internal/redact"
	"tutela/backend/internal/rpcerr"
	"tutela/backend/internal/weekend"
)

type node struct{ c *ethclient.Client }

// safe keeps the HTTP status (403, 429) that rpcerr.Safe drops, and nothing else from the client.
func safe(err error) error {
	var h rpc.HTTPError
	if errors.As(err, &h) {
		return fmt.Errorf("rpc http status %d", h.StatusCode)
	}
	return rpcerr.Safe(err)
}

func (n node) Latest(ctx context.Context) (uint64, error) {
	v, err := n.c.BlockNumber(ctx)
	return v, safe(err)
}

func (n node) BlockTime(ctx context.Context, number uint64) (uint64, error) {
	h, err := n.c.HeaderByNumber(ctx, new(big.Int).SetUint64(number))
	if err != nil {
		return 0, safe(err)
	}
	return h.Time, nil
}

func (n node) Call(ctx context.Context, to common.Address, data []byte, block uint64) ([]byte, error) {
	out, err := n.c.CallContract(ctx, ethereum.CallMsg{To: &to, Data: data}, new(big.Int).SetUint64(block))
	return out, safe(err)
}

func (n node) Logs(ctx context.Context, addrs []common.Address, topic common.Hash, from, to uint64) ([]types.Log, error) {
	out, err := n.c.FilterLogs(ctx, ethereum.FilterQuery{
		FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(to), Addresses: addrs, Topics: [][]common.Hash{{topic}},
	})
	return out, safe(err)
}

func main() {
	fromFlag := flag.String("from", "2026-09-01T00:00:00Z", "window start (UTC, RFC 3339), included")
	toFlag := flag.String("to", "2026-12-01T00:00:00Z", "window end (UTC, RFC 3339), excluded")
	toLatest := flag.Bool("to-latest", false, "end the window at the latest block (a refresh; the result is a different, labelled run)")
	rangeSize := flag.Uint64("range-size", 5000, "blocks per eth_getLogs call")
	out := flag.String("out", "", "write the result to this file")
	check := flag.String("check", "", "rebuild and compare with this file (exit 1 when the bytes differ)")
	flag.Parse()
	if (*out == "") == (*check == "") {
		fatal("give exactly one of -out and -check")
	}
	url := os.Getenv("BASE_RPC_URL")
	if url == "" {
		fatal("BASE_RPC_URL is not set")
	}
	stderr := redact.Writer(os.Stderr, url)
	from, err := time.Parse(time.RFC3339, *fromFlag)
	if err != nil {
		fatal("bad -from")
	}
	to, err := time.Parse(time.RFC3339, *toFlag)
	if err != nil {
		fatal("bad -to")
	}
	cfg, err := config.Load(config.Root())
	if err != nil {
		fmt.Fprintln(stderr, "config:", err)
		os.Exit(1)
	}
	client, err := ethclient.Dial(url)
	if err != nil {
		fmt.Fprintln(stderr, "rpc:", safe(err))
		os.Exit(1)
	}
	defer client.Close()
	ctx := context.Background()
	n := node{client}
	if *toLatest {
		head, err := n.Latest(ctx)
		if err == nil {
			var t uint64
			t, err = n.BlockTime(ctx, head)
			to = time.Unix(int64(t), 0).UTC()
		}
		if err != nil {
			fmt.Fprintln(stderr, "latest block:", err)
			os.Exit(1)
		}
	}
	res, err := gaphistory.Build(ctx, n, gaphistory.Params{Spoke: cfg.Spoke, From: from, To: to, RangeSize: *rangeSize, Windows: weekend.PauseWindows})
	if err != nil {
		fmt.Fprintln(stderr, "build:", err)
		if strings.Contains(err.Error(), "status 413") {
			fmt.Fprintf(stderr, "the node refused a range of %d blocks as too large: run again with a smaller -range-size (nothing was retried)\n", *rangeSize)
		}
		os.Exit(1)
	}
	body, err := gaphistory.Encode(res)
	if err != nil {
		fmt.Fprintln(stderr, "encode:", err)
		os.Exit(1)
	}
	fmt.Printf("spoke %s oracle %s window blocks %d to %d\n", res.Source.Spoke, res.Source.Oracle, res.Window.FromBlock, res.Window.ToBlock)
	for _, s := range res.Stocks {
		fmt.Printf("reserve %d %s proxy %s aggregators %v updates %d worst %s%% on %s (%s to %s)\n", s.Reserve, s.Symbol, s.Proxy, s.Aggregators, s.Updates, s.Percent, s.Date, s.Before, s.After)
	}
	fmt.Printf("largest %s %s%% on %s\n", res.Largest.Symbol, res.Largest.Percent, res.Largest.Date)
	if *check != "" {
		old, err := os.ReadFile(*check)
		if err != nil {
			fmt.Fprintln(stderr, "read:", err)
			os.Exit(1)
		}
		if !bytes.Equal(old, body) {
			fmt.Println("DIFF: the rebuilt bytes differ from", *check)
			os.Exit(1)
		}
		fmt.Printf("SAME: %d bytes match %s\n", len(body), *check)
		return
	}
	if err := os.WriteFile(*out, body, 0o644); err != nil {
		fmt.Fprintln(stderr, "write:", err)
		os.Exit(1)
	}
	fmt.Printf("wrote %d bytes to %s\n", len(body), *out)
}

func fatal(msg string) {
	fmt.Fprintln(os.Stderr, msg)
	os.Exit(2)
}
