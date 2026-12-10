package main

import (
	"context"
	"errors"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"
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

// logURLs reads TUTELA_LOG_RPC_URL: a comma-separated list of log-only nodes, tried in order before the main node. Spaces around an
// item are trimmed. Unset gives none. A set value with an empty item is an error that does not print the value.
func logURLs() ([]string, error) {
	raw, set := os.LookupEnv("TUTELA_LOG_RPC_URL")
	if !set || raw == "" {
		return nil, nil
	}
	var out []string
	for _, item := range strings.Split(raw, ",") {
		if item = strings.TrimSpace(item); item == "" {
			return nil, errors.New("TUTELA_LOG_RPC_URL has an empty item")
		}
		out = append(out, item)
	}
	return out, nil
}

// dialLogNode connects one log-only node. It serves eth_getLogs and its own block number for the log index and nothing else. The error
// never holds the address.
func dialLogNode(ctx context.Context, url string) (*ethclient.Client, error) {
	client, err := rpc.DialOptions(ctx, url, rpc.WithHTTPClient(&http.Client{Timeout: rpcCallTimeout}))
	if err != nil {
		return nil, errors.New("rpc dial failed")
	}
	return ethclient.NewClient(client), nil
}

// requireSameChain refuses a log node that is on another chain than the main node: logs of the wrong chain must never count.
// The error names no address.
func requireSameChain(ctx context.Context, logNode, mainNode *ethclient.Client) error {
	want, err := mainNode.ChainID(ctx)
	if err != nil {
		return errors.New("main node chain id unreadable")
	}
	got, err := logNode.ChainID(ctx)
	if err != nil {
		return errors.New("log node chain id unreadable")
	}
	if got.Cmp(want) != 0 {
		return errors.New("log node is on another chain than the main node")
	}
	return nil
}

// logPoll reads TUTELA_LOG_POLL: the wait between log index passes, as a duration such as "2s". Unset gives 0, the default of the
// mode. A value under 250ms or over 1m, or one that is not a duration, is an error.
func logPoll() (time.Duration, error) {
	raw := os.Getenv("TUTELA_LOG_POLL")
	if raw == "" {
		return 0, nil
	}
	d, err := time.ParseDuration(raw)
	if err != nil || d < 250*time.Millisecond || d > time.Minute {
		return 0, errors.New("TUTELA_LOG_POLL must be a duration from 250ms to 1m")
	}
	return d, nil
}
