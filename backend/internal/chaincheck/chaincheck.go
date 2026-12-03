// Package chaincheck checks that the RPC node is the live chain the config names: at start, and while running.
// Errors name the failed check only. They never carry text from the node or the RPC address.
package chaincheck

import (
	"context"
	"errors"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
)

// Caller is the part of an RPC client that this package uses. *rpc.Client satisfies it.
type Caller interface {
	CallContext(ctx context.Context, result any, method string, args ...any) error
}

// Env holds the clock and the sleep, so tests need no real waits. The zero value uses real time.
type Env struct {
	// StartTimeout can only shorten the limit of Verify (see ClampStartTimeout).
	StartTimeout time.Duration
	Now          func() time.Time
	Sleep        func(ctx context.Context, d time.Duration) error
}

func (e Env) now() time.Time {
	if e.Now != nil {
		return e.Now()
	}
	return time.Now()
}

func (e Env) sleep(ctx context.Context, d time.Duration) error {
	if e.Sleep != nil {
		return e.Sleep(ctx, d)
	}
	select {
	case <-time.After(d):
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

const (
	// DefaultStartTimeout bounds the start check as a whole; a provider that never answers refuses the start.
	DefaultStartTimeout = 30 * time.Second
	// DefaultPollTimeout bounds each head poll after start.
	DefaultPollTimeout = 5 * time.Second
	// MaxHeadAge is how old the latest block may be, at start and while running.
	MaxHeadAge = 60 * time.Second
	// advanceWait is the wait between the two block reads at start.
	advanceWait = 6 * time.Second
	// minAdvance is how far the head must move in advanceWait.
	minAdvance = 2
)

// ClampStartTimeout lets a hook only tighten the start-check limit: a value of 0 or less, or of
// DefaultStartTimeout or more, gives DefaultStartTimeout.
func ClampStartTimeout(d time.Duration) time.Duration {
	if d <= 0 || d >= DefaultStartTimeout {
		return DefaultStartTimeout
	}
	return d
}

// ClampPollTimeout lets a hook only tighten the limit of one poll, the same way.
func ClampPollTimeout(d time.Duration) time.Duration {
	if d <= 0 || d >= DefaultPollTimeout {
		return DefaultPollTimeout
	}
	return d
}

// isJSONRPCError is true for an error answer from the node (for example "method not found"), as opposed to
// a transport failure.
func isJSONRPCError(err error) bool {
	var httpErr rpc.HTTPError
	if errors.As(err, &httpErr) {
		return false
	}
	var rpcErr rpc.Error
	return errors.As(err, &rpcErr)
}

func httpStatus(err error) int {
	var httpErr rpc.HTTPError
	if errors.As(err, &httpErr) {
		return httpErr.StatusCode
	}
	return 0
}

type head struct {
	Number    hexutil.Uint64 `json:"number"`
	Timestamp hexutil.Uint64 `json:"timestamp"`
}

func readHead(ctx context.Context, c Caller) (head, error) {
	var h head
	if err := c.CallContext(ctx, &h, "eth_getBlockByNumber", "latest", false); err != nil {
		return head{}, err
	}
	return h, nil
}

// Verify stops the start when the node is not the chain the config names. Every mode checks eth_chainId.
// Mainnet mode also refuses an Anvil node and a chain that is not live:
//   - web3_clientVersion: an error answer passes, a value naming "anvil" in any case refuses;
//   - anvil_nodeInfo: an error answer or HTTP 400, 404 or 405 passes, a result refuses;
//   - the latest block is at most MaxHeadAge old, and the head rises by 2 or more in 6 seconds.
//
// A transport failure on any call is an unknown result and refuses. On success it returns one log line with
// the category of each result, never a body.
func Verify(ctx context.Context, c Caller, cfg config.Config, env Env) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, ClampStartTimeout(env.StartTimeout))
	defer cancel()
	var id hexutil.Uint64
	if err := c.CallContext(ctx, &id, "eth_chainId"); err != nil {
		return "", errors.New("chain id check failed: eth_chainId did not answer")
	}
	if uint64(id) != cfg.ChainID {
		return "", fmt.Errorf("chain id check failed: the RPC node is on chain id %d, the config says %d", uint64(id), cfg.ChainID)
	}
	summary := fmt.Sprintf("start check: chainId %d", uint64(id))
	if cfg.Mode != config.ModeMainnet {
		// Fork mode runs only against a local Anvil fork: the node must answer anvil_nodeInfo. This is the same probe
		// that mainnet mode uses to refuse Anvil. The default config is the fork file, so a start that forgot
		// TUTELA_CONFIG fails here.
		answered, _, err := probeNodeInfo(ctx, c)
		if err != nil {
			return "", errors.New("Anvil check failed: fork mode needs a local Anvil fork and anvil_nodeInfo gave no usable answer; set TUTELA_CONFIG for a mainnet start")
		}
		if !answered {
			return "", errors.New("Anvil check failed: fork mode needs a local Anvil fork and this node is not one; set TUTELA_CONFIG for a mainnet start")
		}
		return summary + "; fork mode, anvil_nodeInfo answered", nil
	}

	var version string
	versionResult := "ok (not anvil)"
	if err := c.CallContext(ctx, &version, "web3_clientVersion"); err != nil {
		if !isJSONRPCError(err) {
			return "", errors.New("Anvil check failed: web3_clientVersion gave no usable answer")
		}
		versionResult = "jsonrpc-error"
	} else if strings.Contains(strings.ToLower(version), "anvil") {
		return "", errors.New("Anvil check failed: mainnet mode refuses an Anvil RPC node (web3_clientVersion names Anvil)")
	}

	answered, infoResult, err := probeNodeInfo(ctx, c)
	if err != nil {
		return "", err
	}
	if answered {
		return "", errors.New("Anvil check failed: mainnet mode refuses an Anvil RPC node (anvil_nodeInfo answered)")
	}

	first, err := readHead(ctx, c)
	if err != nil {
		return "", errors.New("live chain check failed: the latest block could not be read")
	}
	if age := env.now().Sub(time.Unix(int64(first.Timestamp), 0)); age > MaxHeadAge || age < -MaxHeadAge {
		return "", errors.New("live chain check failed: the latest block is not within 60 seconds of the clock (a pinned or stalled chain)")
	}
	if err := env.sleep(ctx, advanceWait); err != nil {
		return "", errors.New("live chain check failed: interrupted")
	}
	second, err := readHead(ctx, c)
	if err != nil {
		return "", errors.New("live chain check failed: the latest block could not be read again")
	}
	if uint64(second.Number) < uint64(first.Number)+minAdvance {
		return "", errors.New("live chain check failed: the head did not rise by 2 blocks in 6 seconds")
	}
	return fmt.Sprintf("%s; clientVersion %s; anvil_nodeInfo %s; head fresh, +%d blocks in 6 s",
		summary, versionResult, infoResult, uint64(second.Number)-uint64(first.Number)), nil
}

// probeNodeInfo asks anvil_nodeInfo. answered is true when the node returned a result (an Anvil node). A JSON-RPC error
// answer, or HTTP 400, 404 or 405, means no Anvil answer and gives the category in result. Any other failure is an
// unknown result and returns an error.
func probeNodeInfo(ctx context.Context, c Caller) (answered bool, result string, err error) {
	var info any
	result = "jsonrpc-error"
	if callErr := c.CallContext(ctx, &info, "anvil_nodeInfo"); callErr == nil {
		return true, "answered", nil
	} else if !isJSONRPCError(callErr) {
		switch status := httpStatus(callErr); status {
		case http.StatusBadRequest, http.StatusNotFound, http.StatusMethodNotAllowed:
			result = fmt.Sprintf("http-%d", status)
		default:
			return false, "", errors.New("Anvil check failed: anvil_nodeInfo gave no usable answer")
		}
	}
	return false, result, nil
}

// Monitor tracks whether the head still advances after start.
type Monitor struct {
	mu      sync.Mutex
	c       Caller
	env     Env
	timeout time.Duration
	last    uint64
	lastAt  time.Time
	started bool
}

// NewMonitor starts a monitor that counts from now.
func NewMonitor(c Caller, env Env) *Monitor {
	return &Monitor{c: c, env: env, timeout: DefaultPollTimeout, lastAt: env.now()}
}

// SetPollTimeout shortens the limit of one poll (never beyond DefaultPollTimeout). Call it before Run.
func (m *Monitor) SetPollTimeout(d time.Duration) { m.timeout = ClampPollTimeout(d) }

// Poll reads the head once under its own timeout. A failed or timed-out read counts as no advance.
func (m *Monitor) Poll(ctx context.Context) {
	ctx, cancel := context.WithTimeout(ctx, m.timeout)
	defer cancel()
	var n hexutil.Uint64
	if err := m.c.CallContext(ctx, &n, "eth_blockNumber"); err != nil {
		return
	}
	m.mu.Lock()
	defer m.mu.Unlock()
	if !m.started || uint64(n) > m.last {
		m.last, m.lastAt, m.started = uint64(n), m.env.now(), true
	}
}

// Run polls every 10 seconds until ctx ends.
func (m *Monitor) Run(ctx context.Context) {
	for {
		m.Poll(ctx)
		if err := m.env.sleep(ctx, 10*time.Second); err != nil {
			return
		}
	}
}

// Ready is false when the head has not advanced for more than MaxHeadAge.
func (m *Monitor) Ready() bool {
	m.mu.Lock()
	defer m.mu.Unlock()
	return m.env.now().Sub(m.lastAt) <= MaxHeadAge
}
