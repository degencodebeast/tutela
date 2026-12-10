package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strconv"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/logindex"
)

// logRange reads TUTELA_LOG_RANGE: the widest log query in blocks. Unset gives 0, which means the default. A value that is
// not a whole number above 0 is an error, so a typo never becomes a silent default.
func logRange() (uint64, error) {
	raw := os.Getenv("TUTELA_LOG_RANGE")
	if raw == "" {
		return 0, nil
	}
	n, err := strconv.ParseUint(raw, 10, 64)
	if err != nil || n == 0 {
		return 0, errors.New("TUTELA_LOG_RANGE must be a whole number above 0")
	}
	return n, nil
}

// dialLogNode connects the optional log-only node (TUTELA_LOG_RPC_URL). It serves eth_getLogs and its own block number for the
// log index and nothing else. Unset gives no node. The error never holds the address.
func dialLogNode(ctx context.Context) (logindex.Node, error) {
	url := os.Getenv("TUTELA_LOG_RPC_URL")
	if url == "" {
		return nil, nil
	}
	client, err := rpc.DialOptions(ctx, url, rpc.WithHTTPClient(&http.Client{Timeout: rpcCallTimeout}))
	if err != nil {
		return nil, errors.New("log rpc dial failed")
	}
	return ethclient.NewClient(client), nil
}
