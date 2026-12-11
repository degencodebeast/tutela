package main

import (
	"context"
	"errors"
	"net/http"
	neturl "net/url"
	"os"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/nodeguard"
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
//
// Its requests go through the pacer of its address (pacers): when the address is also one of the server's nodes, they share that node's bucket; an address of its
// own gets a bucket at the default rate.
func dialLogNode(ctx context.Context, rawURL string, pacers *nodeguard.Registry) (*ethclient.Client, error) {
	var transport http.RoundTripper = http.DefaultTransport
	if u, err := neturl.Parse(rawURL); err == nil && pacers != nil {
		transport = pacers.Transport(http.DefaultTransport, u, nodeguard.DefaultRPS)
	}
	client, err := rpc.DialOptions(ctx, rawURL, rpc.WithHTTPClient(&http.Client{Timeout: rpcCallTimeout, Transport: transport}))
	if err != nil {
		return nil, errors.New("rpc dial failed")
	}
	return ethclient.NewClient(client), nil
}

// checkedNode is a log node whose chain id is checked lazily, at its first use and again after a failed check: a 429 at start never drops
// the node until restart. Only a chain id that differs from the main node's disables it, for good. Errors name no address.
type checkedNode struct {
	log, main *ethclient.Client
	mu        sync.Mutex
	verified  bool
	wrong     bool
}

func newCheckedNode(log, main *ethclient.Client) *checkedNode {
	return &checkedNode{log: log, main: main}
}

func (c *checkedNode) verify(ctx context.Context) error {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.wrong {
		return errors.New("log node is on another chain than the main node")
	}
	if c.verified {
		return nil
	}
	want, err := c.main.ChainID(ctx)
	if err != nil {
		return errors.New("main node chain id unreadable")
	}
	got, err := c.log.ChainID(ctx)
	if err != nil {
		return errors.New("log node chain id unreadable")
	}
	if got.Cmp(want) != 0 {
		c.wrong = true
		return errors.New("log node is on another chain than the main node")
	}
	c.verified = true
	return nil
}

func (c *checkedNode) BlockNumber(ctx context.Context) (uint64, error) {
	if err := c.verify(ctx); err != nil {
		return 0, err
	}
	return c.log.BlockNumber(ctx)
}

func (c *checkedNode) FilterLogs(ctx context.Context, q ethereum.FilterQuery) ([]types.Log, error) {
	if err := c.verify(ctx); err != nil {
		return nil, err
	}
	return c.log.FilterLogs(ctx, q)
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

// deadNode stands in for a log node that could not be dialled, so the names "log 1", "log 2" stay by place in the list. It always fails.
type deadNode struct{}

func (deadNode) BlockNumber(context.Context) (uint64, error) {
	return 0, errors.New("log node not dialled")
}
func (deadNode) FilterLogs(context.Context, ethereum.FilterQuery) ([]types.Log, error) {
	return nil, errors.New("log node not dialled")
}
