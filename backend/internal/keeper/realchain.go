package keeper

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"math"
	"math/big"
	"net/http"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/rpcerr"
)

// Multicall3 is at the same address on every chain, Base included (and so on a fork of Base).
var Multicall3 = common.HexToAddress("0xcA11bde05977b3631167028862bE2a173976CA11")

const multicallABIJSON = `[{"type":"function","name":"aggregate3","stateMutability":"payable",
 "inputs":[{"name":"calls","type":"tuple[]","components":[{"name":"target","type":"address"},{"name":"allowFailure","type":"bool"},{"name":"callData","type":"bytes"}]}],
 "outputs":[{"name":"returnData","type":"tuple[]","components":[{"name":"success","type":"bool"},{"name":"returnData","type":"bytes"}]}]}]`

var multicallABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(multicallABIJSON))
	if err != nil {
		panic(err)
	}
	return a
}()

type call3 struct {
	Target       common.Address
	AllowFailure bool
	CallData     []byte
}

type result3 struct {
	Success    bool
	ReturnData []byte
}

// loansPerCall bounds one batched call: two reads per loan.
const loansPerCall = 200

// RealChain reads and writes the real guard through one or two RPC nodes and signs with the keeper's key.
type RealChain struct {
	clients   []*rpc.Client
	cfg       config.Config
	key       *ecdsa.PrivateKey
	from      common.Address
	suffix    []byte
	chainID   *big.Int
	maxCost   *big.Int
	bumpRoom  int // the bumps the first send leaves room for
	opTimeout time.Duration

	mu     sync.Mutex
	active int

	logClients   []*rpc.Client // optional log-only nodes (see SetLogClients)
	logMu        sync.Mutex
	now          func() time.Time // the clock of the node cool-downs (nil: time.Now)
	checkTimeout time.Duration    // bound of the whole startup check (0: DefaultCheckTimeout)
	logTimeout   time.Duration    // bound of one log query on one node (0: DefaultLogTimeout)
	spans        map[*rpc.Client]*spanState
	cool         map[*rpc.Client]*coolState
	logDown      time.Time // since when a log node has been failing (zero: none is)

	pinMu  sync.Mutex // guards pin and pinned; never held across a request
	pin    uint64     // the nonce of a clearly refused send: the next Send uses it while the latest nonce is <= it (see nextNonce)
	pinned bool
}

// checkAccount: on mainnet the keeper signs only as the account the config names (the gas wallet that the low-gas alert
// reads and the builder funds). The fork keeper uses a fresh key per run and has no configured account.
func checkAccount(cfg config.Config, from common.Address) error {
	if cfg.Mode != config.ModeMainnet {
		return nil
	}
	if cfg.Keeper == (common.Address{}) {
		return errors.New("the mainnet config names no keeper account (keeper.address)")
	}
	if from != cfg.Keeper {
		return fmt.Errorf("the key's account %s is not the configured keeper %s", from.Hex(), cfg.Keeper.Hex())
	}
	return nil
}

// NewChain makes the real chain. clients[0] is the main node; a second one is the backup. The Builder Code suffix
// comes from the shared config.
func NewChain(ctx context.Context, clients []*rpc.Client, cfg config.Config, key *ecdsa.PrivateKey) (*RealChain, error) {
	if len(clients) == 0 {
		return nil, errors.New("no RPC client")
	}
	if !cfg.GuardDeployed() {
		return nil, loan.ErrGuardNotDeployed
	}
	suffix, err := BuilderCodeSuffix(cfg.BuilderCode.Value)
	if err != nil {
		return nil, err
	}
	if err := checkAccount(cfg, crypto.PubkeyToAddress(key.PublicKey)); err != nil {
		return nil, err
	}
	c := &RealChain{clients: clients, cfg: cfg, key: key, from: crypto.PubkeyToAddress(key.PublicKey), suffix: suffix, maxCost: DefaultMaxCostWei, bumpRoom: DefaultBumpRoom, opTimeout: DefaultCycleTimeout}
	var id *big.Int
	if err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		id, err = e.ChainID(ctx)
		return
	}); err != nil {
		return nil, fmt.Errorf("chain id: %w", err)
	}
	if id.Uint64() != cfg.ChainID {
		return nil, fmt.Errorf("the node is on chain %s, the config says %d", id, cfg.ChainID)
	}
	c.chainID = id
	return c, nil
}

// Address is the keeper's account.
func (c *RealChain) Address() common.Address { return c.from }

// do runs fn on the active node; if it fails, on the other node. A node that answers becomes the active one.
// An error here is a failed read or a clear refusal of a send (see clearRefusals): both are tried on the other node. An
// UnconfirmedSend is not: the node may hold the signed transaction.
func (c *RealChain) do(ctx context.Context, fn func(context.Context, *ethclient.Client, *rpc.Client) error) error {
	c.mu.Lock()
	first := c.active
	c.mu.Unlock()
	var err error
	for i := range c.clients {
		idx := (first + i) % len(c.clients)
		cl := c.clients[idx]
		cctx, cancel := context.WithTimeout(ctx, c.opTimeout)
		err = fn(cctx, ethclient.NewClient(cl), cl)
		cancel()
		if err == nil {
			c.mu.Lock()
			c.active = idx
			c.mu.Unlock()
			return nil
		}
		var unconfirmed *UnconfirmedSend
		if errors.As(err, &unconfirmed) {
			break // the node may hold the signed transaction: a send on the other node would sign a second one at the next nonce
		}
		if ctx.Err() != nil {
			break
		}
	}
	var u *UnconfirmedSend
	if errors.As(err, &u) { // keep the signed transaction's hash and nonce; the error text stays free of the address
		return &UnconfirmedSend{Sent: u.Sent, Err: rpcerr.Safe(u.Err)}
	}
	return rpcerr.Safe(err)
}

func (c *RealChain) Head(ctx context.Context) (Head, error) {
	var h *types.Header
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		h, err = e.HeaderByNumber(ctx, nil)
		return
	})
	if err != nil {
		return Head{}, err
	}
	return Head{Number: h.Number.Uint64(), Time: h.Time}, nil
}

func (c *RealChain) DeployBlock() uint64 { return c.cfg.DeployBlock }

// SetLogClients sets the nodes that answer eth_getLogs first (and the eth_blockNumber that clamps each range). Every other
// request goes to the main nodes only. A failed log query falls back to the main nodes.
func (c *RealChain) SetLogClients(clients []*rpc.Client) { c.logClients = clients }

// CheckLogRange asks each node that can serve logs one eth_getLogs query of rng blocks ending at its head (a log node first, then the
// main node, then the backup) and says in one line per node, named by role and never by address, whether it cannot serve that range.
// It changes nothing and never stops the process.
func (c *RealChain) CheckLogRange(ctx context.Context, rng uint64, logf func(string, ...any)) {
	type node struct {
		role string
		cl   *rpc.Client
	}
	var nodes []node
	for i, cl := range c.logClients {
		nodes = append(nodes, node{fmt.Sprintf("log %d", i+1), cl}) // named by place in the list, never by address
	}
	for i, cl := range c.clients {
		role := "main"
		if i > 0 {
			role = "backup"
		}
		nodes = append(nodes, node{role, cl})
	}
	set, revoked := c.cfg.GuardABI.Events["RuleSet"], c.cfg.GuardABI.Events["Revoked"]
	bound := c.checkTimeout
	if bound == 0 {
		bound = DefaultCheckTimeout
	}
	ctx, stop := context.WithTimeout(ctx, bound) // the whole check, so the first cycle never waits long
	defer stop()
	for i, n := range nodes {
		// Each node gets an equal share of what is left, so a hung node never leaves the next one unchecked.
		dl, _ := ctx.Deadline()
		cctx, cancel := context.WithTimeout(ctx, min(c.opTimeout, time.Until(dl)/time.Duration(len(nodes)-i)))
		e := ethclient.NewClient(n.cl)
		if strings.HasPrefix(n.role, "log") { // a log node on another chain must not count as a working one
			id, idErr := e.ChainID(cctx)
			switch {
			case idErr != nil:
				logf("log range check: the %s node did not answer the chain check: %v", n.role, rpcerr.Safe(idErr))
			case id.Cmp(c.chainID) != 0:
				logf("log range check: the %s node is on another chain (%s, not %s); it is not used", n.role, id, c.chainID)
				c.dropLogClient(n.cl)
				cancel()
				continue
			}
		}
		head, err := e.BlockNumber(cctx)
		if err == nil {
			from := c.cfg.DeployBlock
			if head >= rng && head-rng+1 > from {
				from = head - rng + 1
			}
			_, err = e.FilterLogs(cctx, ethereum.FilterQuery{
				FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(head),
				Addresses: []common.Address{c.cfg.Guard}, Topics: [][]common.Hash{{set.ID, revoked.ID}},
			})
		}
		cancel()
		switch {
		case err == nil:
			logf("log range check: the %s node serves a range of %d blocks", n.role, rng)
		case rangeLimit(err):
			logf("log range check: the %s node cannot serve a range of %d blocks (it refuses the size); a scan shrinks the range on that node", n.role, rng)
		default:
			logf("log range check: the %s node did not answer the check: %v", n.role, rpcerr.Safe(err))
		}
	}
}

// ErrLogBehind: every node that could answer the log query is far behind the head the keeper reads.
var ErrLogBehind = errors.New("every log node is behind the main head")

func (c *RealChain) dropLogClient(cl *rpc.Client) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	kept := c.logClients[:0:0]
	for _, x := range c.logClients {
		if x != cl {
			kept = append(kept, x)
		}
	}
	c.logClients = kept
}

// rpcAnswer gives the lower-case text of a JSON-RPC answer from a node; ok is false for a transport failure or an HTTP error
// status (a 429 is an HTTP status: it is a back-off, never a range refusal). The text is read here because rpcerr.Safe hides it.
func rpcAnswer(err error) (string, bool) {
	var answer rpc.Error
	var httpErr rpc.HTTPError
	if !errors.As(err, &answer) || errors.As(err, &httpErr) {
		return "", false
	}
	return strings.ToLower(answer.Error()), true
}

// pastHead says whether a node answered that the range goes beyond its head ("block range extends beyond current head block").
// It is not a range refusal: the end is lowered, the range is not shrunk.
func pastHead(err error) bool {
	msg, ok := rpcAnswer(err)
	return ok && (strings.Contains(msg, "beyond") || strings.Contains(msg, "head block") || strings.Contains(msg, "after last block") || strings.Contains(msg, "not yet"))
}

// rangeLimit says whether a node's answer means "that block range is too large": a JSON-RPC answer that names the size of the range or
// the number of results. A rate limit, a quota and a past-head answer are other kinds and never match.
func rangeLimit(err error) bool {
	msg, ok := rpcAnswer(err)
	if !ok || pastHead(err) {
		return false
	}
	for _, w := range []string{"rate", "quota", "too many requests", "throttl", "capacity", "request limit", "daily"} {
		if strings.Contains(msg, w) {
			return false
		}
	}
	size := false
	for _, w := range []string{"large", "exceed", "limit", "max", "too "} {
		size = size || strings.Contains(msg, w)
	}
	if strings.Contains(msg, "range") && size {
		return true
	}
	for _, w := range []string{"more than 10000", "more than 10,000", "response size", "too many results", "too many logs", "-32701"} {
		if strings.Contains(msg, w) {
			return true
		}
	}
	return false
}

// spanOf is the most blocks one log query asks of node cl (MaxUint64: no limit of its own). Each node has its own: a refusal by one
// node never changes what another is asked.
func (c *RealChain) spanOf(cl *rpc.Client) uint64 {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	if st := c.spans[cl]; st != nil && st.span != 0 {
		if c.clock().Sub(st.at) >= spanRetryAfter {
			st.span, st.good = 0, 0 // try the configured size again; a real limit shrinks it once more
			return math.MaxUint64
		}
		return st.span
	}
	return math.MaxUint64
}

// shrink keeps a smaller range for cl after a refusal; grow counts the full-size queries since and doubles the range after growAfter
// of them, so one refusal never fixes a small range for ever (it recovers to the size the keeper asks for).
func (c *RealChain) shrink(cl *rpc.Client, n uint64) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	if c.spans == nil {
		c.spans = map[*rpc.Client]*spanState{}
	}
	c.spans[cl] = &spanState{span: max(n, 1), at: c.clock()}
}

const growAfter = 50

func (c *RealChain) grow(cl *rpc.Client, full uint64) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	st := c.spans[cl]
	if st == nil || st.span == 0 || full < st.span {
		return // no limit of its own, or not a query at the limit
	}
	if st.good++; st.good >= growAfter {
		st.good = 0
		if st.span >= 1<<20 {
			st.span = 0
		} else {
			st.span *= 2
		}
	}
}

type spanState struct {
	span uint64 // 0: no limit
	good int
	at   time.Time // when it was shrunk
}

// coolState is the cool-down of a log node after a failure: it is not asked until `until`, and each failure doubles the wait (to 60 s).
type coolState struct {
	fails int
	until time.Time
}

const (
	// DefaultLogTimeout bounds one log query on one node (a whole log read is bounded by twice this).
	DefaultLogTimeout = 5 * time.Second
	// maxCatchUpQueries: a node whose range would need more queries than this to reach the head is skipped for the read, not tried.
	maxCatchUpQueries = 1000
	// maxFallbackQueries: the most queries a main node may need for a log read while a log node is listed.
	maxFallbackQueries = 4
	// logLagBlocks: a node this far or more behind the end the keeper asks for is behind, not at its head.
	logLagBlocks = 50
)

// DefaultCheckTimeout bounds the whole startup log check.
const DefaultCheckTimeout = 5 * time.Second

var errSmallRange = errors.New("a node's log range is too small for this catch-up")

func (c *RealChain) clock() time.Time {
	if c.now != nil {
		return c.now()
	}
	return time.Now()
}

// spanRetryAfter: a node whose range was shrunk is asked at the configured size again after this long.
const spanRetryAfter = 2 * time.Minute

// logNodes lists the nodes a log read may use, in order: the log nodes, then the main nodes starting at the active one. It reads the
// active index and never changes it: a main node that only refuses logs must not move the reads and the sends to the backup.
func (c *RealChain) logNodes() []*rpc.Client {
	c.logMu.Lock()
	out := append([]*rpc.Client(nil), c.logClients...)
	c.logMu.Unlock()
	c.mu.Lock()
	first := c.active
	c.mu.Unlock()
	for i := range c.clients {
		out = append(out, c.clients[(first+i)%len(c.clients)])
	}
	return out
}

// RuleEvents reads the guard's rule logs in [from, to] from the first node that answers: the end is clamped to the head of THAT node;
// a node that refuses a range as too large is asked again with half of it (kept for that node only); a node far behind the end asked
// for, or one whose range is too small for the catch-up, is passed over. Each node, and the whole read, has a time bound. covered is the
// last block read; below from means the node has nothing at or above from.
func (c *RealChain) RuleEvents(ctx context.Context, from, to uint64) ([]RuleEvent, uint64, error) {
	if from < c.cfg.DeployBlock { // a second floor: no log query goes below the guard's deploy block
		from = c.cfg.DeployBlock
	}
	if to < from {
		return nil, from - 1, nil
	}
	bound := c.logTimeout
	if bound == 0 {
		bound = DefaultLogTimeout
	}
	ctx, stop := context.WithTimeout(ctx, 2*bound)
	defer stop()
	var lastErr error
	behind, small, tried := 0, 0, 0
	for _, cl := range c.logNodes() {
		if ctx.Err() != nil {
			break
		}
		if c.coolingDown(cl) {
			continue
		}
		tried++
		per := bound
		if c.isLogNode(cl) {
			per = bound / time.Duration(max(len(c.logClients), 1)) // all log nodes together take one bound, however many are listed
		}
		nctx, cancel := context.WithTimeout(ctx, per)
		out, covered, err := c.ruleEventsOn(nctx, cl, from, to)
		cancel()
		switch {
		case err == nil:
			c.logNodeOK(cl)
			return out, covered, nil
		case errors.Is(err, ErrLogBehind):
			behind++
			c.logNodeFailed(cl)
		case errors.Is(err, errSmallRange):
			small++
		default:
			lastErr = err
			c.logNodeFailed(cl)
		}
	}
	switch {
	case lastErr != nil:
		return nil, from - 1, rpcerr.Safe(lastErr)
	case behind > 0 && behind+small == tried:
		return nil, from - 1, ErrLogBehind
	case small > 0 && small == tried:
		return nil, from - 1, errSmallRange
	}
	return nil, from - 1, errors.New("no node answered the log query")
}

func (c *RealChain) isLogNode(cl *rpc.Client) bool {
	for _, x := range c.logClients {
		if x == cl {
			return true
		}
	}
	return false
}

// coolingDown says whether a log node failed lately and is not asked yet. Main nodes are never skipped.
func (c *RealChain) coolingDown(cl *rpc.Client) bool {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	st := c.cool[cl]
	return c.isLogNode(cl) && st != nil && c.clock().Before(st.until)
}

func (c *RealChain) logNodeFailed(cl *rpc.Client) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	if !c.isLogNode(cl) {
		return
	}
	if c.cool == nil {
		c.cool = map[*rpc.Client]*coolState{}
	}
	st := c.cool[cl]
	if st == nil {
		st = &coolState{}
		c.cool[cl] = st
	}
	st.fails++
	st.until = c.clock().Add(min(time.Duration(1<<min(st.fails, 6))*time.Second, time.Minute))
	if c.logDown.IsZero() {
		c.logDown = c.clock()
	}
}

func (c *RealChain) logNodeOK(cl *rpc.Client) {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	if c.isLogNode(cl) {
		delete(c.cool, cl)
		c.logDown = time.Time{}
	}
}

// LogNodesDown says whether the log node has been failing for at least d while the main nodes still answer.
func (c *RealChain) LogNodesDown(d time.Duration) bool {
	c.logMu.Lock()
	defer c.logMu.Unlock()
	return len(c.logClients) > 0 && !c.logDown.IsZero() && c.clock().Sub(c.logDown) >= d
}

// ruleEventsOn is one range read on one node.
func (c *RealChain) ruleEventsOn(ctx context.Context, cl *rpc.Client, from, to uint64) ([]RuleEvent, uint64, error) {
	e := ethclient.NewClient(cl)
	set, revoked := c.cfg.GuardABI.Events["RuleSet"], c.cfg.GuardABI.Events["Revoked"]
	head, err := e.BlockNumber(ctx) // the head of this very node
	if err != nil {
		return nil, 0, err
	}
	if to > head && to-head > logLagBlocks {
		return nil, 0, ErrLogBehind
	}
	end := min(to, head)
	if end < from {
		return nil, from - 1, nil
	}
	// A node is skipped (never tried) only when a refusal made its range far too small: under 2% of the range asked and a catch-up of
	// too many queries; or, for a main node while a log node is listed, when its shrunk range needs more than a few queries (it is a
	// fallback for a short read, not the normal path). A node at a range that is a fair part of what is asked goes on from the cursor,
	// within the budget, however far it is.
	if sp := c.spanOf(cl); sp != math.MaxUint64 {
		queries := (head - from + 1) / sp
		fallback := len(c.logClients) > 0 && !c.isLogNode(cl)
		if (sp < (to-from+1)/50 && queries > maxCatchUpQueries) || (fallback && queries > maxFallbackQueries) {
			return nil, 0, errSmallRange
		}
	}
	lowered := false
	for {
		hi := end
		if sp := c.spanOf(cl); hi-from >= sp {
			hi = from + sp - 1
		}
		logs, err := e.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(hi),
			Addresses: []common.Address{c.cfg.Guard}, Topics: [][]common.Hash{{set.ID, revoked.ID}},
		})
		if err != nil {
			if hi > from && rangeLimit(err) {
				c.shrink(cl, (hi-from+1)/2)
				continue
			}
			if pastHead(err) && !lowered && head > from+3 {
				// The node says the end is beyond its head (a lag of a few blocks): lower the end once and ask again. Never an
				// empty answer, and the cursor moves only to what is read.
				lowered, end = true, head-3
				continue
			}
			return nil, 0, err
		}
		c.grow(cl, hi-from+1)
		out := make([]RuleEvent, 0, len(logs))
		for _, l := range logs {
			if len(l.Topics) < 2 {
				return nil, 0, errors.New("a rule log has no borrower topic")
			}
			out = append(out, RuleEvent{Borrower: common.BytesToAddress(l.Topics[1].Bytes()), Revoked: l.Topics[0] == revoked.ID, Block: l.BlockNumber})
		}
		return out, hi, nil // one answered range per call: the keeper asks again from covered + 1
	}
}

// Loans reads the account data and the rule of every borrower with Multicall3: one eth_call for up to 200 loans.
func (c *RealChain) Loans(ctx context.Context, borrowers []common.Address) ([]LoanRead, error) {
	out := make([]LoanRead, 0, len(borrowers))
	for start := 0; start < len(borrowers); start += loansPerCall {
		chunk := borrowers[start:min(start+loansPerCall, len(borrowers))]
		calls := make([]call3, 0, 2*len(chunk))
		for _, b := range chunk {
			acct, err := loan.SpokeABI.Pack("getUserAccountData", b)
			if err != nil {
				return nil, err
			}
			rule, err := c.cfg.GuardABI.Pack("ruleOf", b)
			if err != nil {
				return nil, err
			}
			calls = append(calls, call3{c.cfg.Spoke, true, acct}, call3{c.cfg.Guard, true, rule})
		}
		input, err := multicallABI.Pack("aggregate3", calls)
		if err != nil {
			return nil, err
		}
		var raw []byte
		err = c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
			raw, err = e.CallContract(ctx, ethereum.CallMsg{To: &Multicall3, Data: input}, nil)
			return
		})
		if err != nil {
			return nil, err
		}
		vals, err := multicallABI.Unpack("aggregate3", raw)
		if err != nil || len(vals) != 1 {
			return nil, fmt.Errorf("multicall answer: %v", err)
		}
		results := *abi.ConvertType(vals[0], new([]result3)).(*[]result3)
		if len(results) != len(calls) {
			return nil, errors.New("multicall answered the wrong number of results")
		}
		for i, b := range chunk {
			out = append(out, c.decodeLoan(b, results[2*i], results[2*i+1]))
		}
	}
	return out, nil
}

func (c *RealChain) decodeLoan(b common.Address, acct, rule result3) LoanRead {
	lr := LoanRead{Borrower: b}
	if !acct.Success || !rule.Success {
		return lr
	}
	av, err := loan.SpokeABI.Unpack("getUserAccountData", acct.ReturnData)
	if err != nil {
		return lr
	}
	data := *abi.ConvertType(av[0], new(loan.AccountData)).(*loan.AccountData)
	rv, err := c.cfg.GuardABI.Unpack("ruleOf", rule.ReturnData)
	if err != nil {
		return lr
	}
	r := *abi.ConvertType(rv[0], new(struct {
		Trigger      *big.Int
		Target       *big.Int
		GuardedStock *big.Int
		Active       bool
	})).(*struct {
		Trigger      *big.Int
		Target       *big.Int
		GuardedStock *big.Int
		Active       bool
	})
	lr.Active, lr.Trigger, lr.ReadOK = r.Active, r.Trigger, true
	lr.HasLoan = data.BorrowCount.Sign() > 0
	lr.HealthFactor = data.HealthFactor
	return lr
}

func (c *RealChain) guardUint(ctx context.Context, name string, args ...any) (*big.Int, error) {
	input, err := c.cfg.GuardABI.Pack(name, args...)
	if err != nil {
		return nil, err
	}
	var raw []byte
	if err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		raw, err = e.CallContract(ctx, ethereum.CallMsg{To: &c.cfg.Guard, Data: input}, nil)
		return
	}); err != nil {
		return nil, err
	}
	v, err := c.cfg.GuardABI.Unpack(name, raw)
	if err != nil || len(v) != 1 {
		return nil, fmt.Errorf("%s answer: %v", name, err)
	}
	n, ok := v[0].(*big.Int)
	if !ok {
		if u, ok := v[0].(uint32); ok {
			return new(big.Int).SetUint64(uint64(u)), nil
		}
		return nil, fmt.Errorf("%s did not answer a number", name)
	}
	return n, nil
}

func (c *RealChain) Params(ctx context.Context) (Params, error) {
	var p Params
	var err error
	if p.MinRepay, err = c.guardUint(ctx, "MIN_REPAY"); err != nil {
		return p, err
	}
	if p.MinTip, err = c.guardUint(ctx, "minTip"); err != nil {
		return p, err
	}
	w, err := c.guardUint(ctx, "BUDGET_WINDOW")
	if err != nil {
		return p, err
	}
	t, err := c.guardUint(ctx, "TWAP_WINDOW")
	if err != nil {
		return p, err
	}
	p.BudgetWindow, p.TwapWindow = w.Uint64(), t.Uint64()
	return p, nil
}

func (c *RealChain) Borrower(ctx context.Context, b common.Address) (BorrowerRead, error) {
	var g loan.GuardView
	err := c.do(ctx, func(ctx context.Context, _ *ethclient.Client, cl *rpc.Client) (err error) {
		g, err = loan.NewReader(cl, c.cfg).ReadGuard(ctx, b)
		return
	})
	if err != nil {
		return BorrowerRead{}, err
	}
	input, err := c.cfg.GuardABI.Pack("budgetOf", b)
	if err != nil {
		return BorrowerRead{}, err
	}
	var raw []byte
	if err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		raw, err = e.CallContract(ctx, ethereum.CallMsg{To: &c.cfg.Guard, Data: input}, nil)
		return
	}); err != nil {
		return BorrowerRead{}, err
	}
	v, err := c.cfg.GuardABI.Unpack("budgetOf", raw)
	if err != nil || len(v) != 1 {
		return BorrowerRead{}, fmt.Errorf("budgetOf answer: %v", err)
	}
	bud := *abi.ConvertType(v[0], new(struct {
		WindowStart    *big.Int
		RepaidInWindow *big.Int
		CooldownEnds   *big.Int
	})).(*struct {
		WindowStart    *big.Int
		RepaidInWindow *big.Int
		CooldownEnds   *big.Int
	})
	left, err := c.guardUint(ctx, "budgetLeft", b)
	if err != nil {
		return BorrowerRead{}, err
	}
	return BorrowerRead{Status: g.Status.Kind, Stock: g.Status.Stock, BudgetLeft: left,
		Budget: Budget{WindowStart: bud.WindowStart.Uint64(), CooldownEnds: bud.CooldownEnds.Uint64()}}, nil
}

// protectData is protect(borrower, zeroTip, maxRepay) with the Builder Code suffix: the call simulated and the call sent.
func (c *RealChain) protectData(b common.Address, zeroTip bool, maxRepay *big.Int) ([]byte, error) {
	data, err := c.cfg.GuardABI.Pack("protect", b, zeroTip, maxRepay)
	if err != nil {
		return nil, err
	}
	return WithSuffix(data, c.suffix), nil
}

func (c *RealChain) Preview(ctx context.Context, b common.Address, zeroTip bool, maxRepay *big.Int) (Plan, loan.SimResult, error) {
	input, err := c.cfg.GuardABI.Pack("previewProtect", b, zeroTip, maxRepay)
	if err != nil {
		return Plan{}, loan.SimResult{}, err
	}
	var res loan.SimResult
	if err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		res, err = loan.SimulateCall(ctx, e, &c.cfg.GuardABI, c.from, c.cfg.Guard, input)
		return
	}); err != nil || !res.OK {
		return Plan{}, res, err
	}
	v, err := c.cfg.GuardABI.Unpack("previewProtect", res.Output)
	if err != nil || len(v) != 1 {
		return Plan{}, res, fmt.Errorf("previewProtect answer: %v", err)
	}
	plan := *abi.ConvertType(v[0], new(struct {
		Borrower           common.Address
		Stock              *big.Int
		Repay              *big.Int
		Need               *big.Int
		Slice              *big.Int
		HealthFactorBefore *big.Int
		HealthFactorAfter  *big.Int
		Fee                *big.Int
		Tip                *big.Int
		OraclePrice        *big.Int
		TwapPrice          *big.Int
		FloorPrice         *big.Int
		RestToWallet       bool
	})).(*struct {
		Borrower           common.Address
		Stock              *big.Int
		Repay              *big.Int
		Need               *big.Int
		Slice              *big.Int
		HealthFactorBefore *big.Int
		HealthFactorAfter  *big.Int
		Fee                *big.Int
		Tip                *big.Int
		OraclePrice        *big.Int
		TwapPrice          *big.Int
		FloorPrice         *big.Int
		RestToWallet       bool
	})
	return Plan{Repay: plan.Repay, Tip: plan.Tip, RestToWallet: plan.RestToWallet}, res, nil
}

func (c *RealChain) Simulate(ctx context.Context, b common.Address, zeroTip bool, maxRepay *big.Int) (loan.SimResult, error) {
	data, err := c.protectData(b, zeroTip, maxRepay)
	if err != nil {
		return loan.SimResult{}, err
	}
	var res loan.SimResult
	err = c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		res, err = loan.SimulateCall(ctx, e, &c.cfg.GuardABI, c.from, c.cfg.Guard, data)
		return
	})
	return res, err
}

// DefaultCallTimeout is the deadline of each RPC request (a setting). A node that does not answer a request gives an error
// after it. It is applied to the HTTP request by DialClient, so a read of many calls is not cut at 20 s in total.
const DefaultCallTimeout = 20 * time.Second

// DefaultCycleTimeout bounds one whole read operation (such as the guard read of one loan, about 25 requests) and one whole
// keeper cycle (a setting). It is larger than a request on purpose.
const DefaultCycleTimeout = 120 * time.Second

// SetCycleTimeout sets the bound of one read operation.
func (c *RealChain) SetCycleTimeout(d time.Duration) { c.opTimeout = d }

// DialClient dials an RPC address with a deadline on each request. Errors never hold the address.
func DialClient(ctx context.Context, url string, perRequest time.Duration) (*rpc.Client, error) {
	if !strings.HasPrefix(url, "http://") && !strings.HasPrefix(url, "https://") {
		return rpc.DialContext(ctx, url)
	}
	return rpc.DialOptions(ctx, url, rpc.WithHTTPClient(&http.Client{Timeout: perRequest}))
}

// DefaultBumpRoom is how many 12.5% bumps the first send leaves room for under the cost cap (the keeper's MaxBumps).
const DefaultBumpRoom = 3

// SetBumpRoom sets how many bumps the first send leaves room for.
func (c *RealChain) SetBumpRoom(n int) { c.bumpRoom = n }

// DefaultMaxCostWei is the most one transaction may cost the keeper: gas limit x maxFeePerGas plus the L1 data fee.
// 3e14 wei = 0.0003 ETH, about $0.51 at 1,689.45 USD per ETH (the Chainlink ETH/USD feed at the pinned fork block).
// The L1 data fee (about 5e8 wei on a protect, under 0.2% of the cap) is taken off the cap before the fee cap is set.
var DefaultMaxCostWei = big.NewInt(3e14)

// SetMaxCostWei sets the cap on the total cost of one transaction: gas x maxFeePerGas plus Base's L1 data fee, in wei.
func (c *RealChain) SetMaxCostWei(v *big.Int) { c.maxCost = new(big.Int).Set(v) }

// ErrBaseFeeAboveCap is an ErrCostCap: the base fee alone, times the gas, plus the L1 data fee, already passes the cap.
var ErrBaseFeeAboveCap = fmt.Errorf("%w: the cost cap is below the base fee", ErrCostCap)

// ErrL1FeeUnreadable means Base's L1 data fee could not be read, so the cost of the transaction is not known. The keeper
// refuses to send rather than guess.
var ErrL1FeeUnreadable = errors.New("the L1 data fee could not be read from the gas price oracle, so the cost is unknown")

// GasMarginPercent is added to the simulated gas to make the gas limit of a protect.
const GasMarginPercent = 20

var gasPriceOracle = common.HexToAddress("0x420000000000000000000000000000000000000F")

var oracleABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(`[{"type":"function","name":"getL1Fee","stateMutability":"view","inputs":[{"name":"_data","type":"bytes"}],"outputs":[{"name":"","type":"uint256"}]}]`))
	if err != nil {
		panic(err)
	}
	return a
}()

// l1FeeOf is Base's L1 data fee for signed transaction bytes, from the GasPriceOracle predeploy.
func l1FeeOf(ctx context.Context, e *ethclient.Client, raw []byte) (*big.Int, error) {
	in, err := oracleABI.Pack("getL1Fee", raw)
	if err != nil {
		return nil, ErrL1FeeUnreadable
	}
	out, err := e.CallContract(ctx, ethereum.CallMsg{To: &gasPriceOracle, Data: in}, nil)
	if err != nil || len(out) != 32 {
		return nil, ErrL1FeeUnreadable
	}
	return new(big.Int).SetBytes(out), nil
}

// bump raises a fee by 12.5% and one unit, so a replacement clears the node's minimum (10% on op-geth).
func bump(v *big.Int) *big.Int {
	out := new(big.Int).Mul(v, big.NewInt(1125))
	out.Div(out, big.NewInt(1000))
	return out.Add(out, big.NewInt(1))
}

// txPlan is one transaction before it is signed: gas, the two fees (already held under the cost cap) and the L1 fee.
type txPlan struct {
	gas      uint64
	tip      *big.Int
	feeCap   *big.Int
	l1       *big.Int
	baseFee  *big.Int
	to       common.Address
	data     []byte
	nonce    uint64
	nonceSet bool
	bumps    int
}

func (c *RealChain) draft(p txPlan, tip, feeCap *big.Int) (*types.Transaction, error) {
	return types.SignNewTx(c.key, types.LatestSignerForChainID(c.chainID), &types.DynamicFeeTx{
		ChainID: c.chainID, Nonce: p.nonce, GasTipCap: tip, GasFeeCap: feeCap, Gas: p.gas, To: &p.to, Data: p.data,
	})
}

// plan sets the gas and the fees of a transaction (to, data) so that gas x maxFeePerGas + the L1 data fee stays inside the
// cost cap:
//   - gas: a protect is simulated (eth_estimateGas on the exact call) and given GasMarginPercent on top; a cancel is a plain
//     transfer (21,000);
//   - the L1 fee is read from the GasPriceOracle for a signed draft of the transaction (the fee fields barely change its
//     size); if that read fails it is ErrL1FeeUnreadable;
//   - maxFeePerGas = min(suggested, (cap - L1 fee) / gas), refused (ErrBaseFeeAboveCap) if that is under the base fee;
//   - maxPriorityFeePerGas = min(suggested tip, maxFeePerGas - base fee).
//
// For a replacement of prev, both fees are at least 12.5% higher; if that passes the cap it is ErrCostCap. scale
// multiplies the suggestions (restart cancels).
func (c *RealChain) plan(ctx context.Context, e *ethclient.Client, prev *Sent, scale int64, to common.Address, data []byte, transfer bool) (txPlan, error) {
	p := txPlan{to: to, data: data}
	head, err := e.HeaderByNumber(ctx, nil)
	if err != nil {
		return p, err
	}
	p.baseFee = head.BaseFee
	suggestedTip, err := e.SuggestGasTipCap(ctx)
	if err != nil {
		return p, err
	}
	if transfer {
		p.gas = cancelGas
	} else {
		est, err := e.EstimateGasAtBlock(ctx, ethereum.CallMsg{From: c.from, To: &to, Data: data}, head.Number) // at the head read above, never the node's default (pending)
		if err != nil {
			// Say why: the guard's own decoded refusal, if the call reverts.
			if res, serr := loan.SimulateCall(ctx, e, &c.cfg.GuardABI, c.from, to, data); serr == nil && !res.OK {
				return p, fmt.Errorf("the gas of the call cannot be estimated, it reverts: %s", res.Reason)
			}
			return p, err
		}
		p.gas = est + est*GasMarginPercent/100
	}
	suggestedCap := new(big.Int).Add(new(big.Int).Mul(head.BaseFee, big.NewInt(2)), suggestedTip)
	if scale > 1 {
		suggestedTip, suggestedCap = new(big.Int).Mul(suggestedTip, big.NewInt(scale)), new(big.Int).Mul(suggestedCap, big.NewInt(scale))
	}
	if prev != nil {
		p.nonce, p.nonceSet = prev.Nonce, true
	}
	d, err := c.draft(p, suggestedTip, suggestedCap)
	if err != nil {
		return p, err
	}
	raw, err := d.MarshalBinary()
	if err != nil {
		return p, err
	}
	if p.l1, err = l1FeeOf(ctx, e, raw); err != nil {
		return p, err
	}
	budget := new(big.Int).Sub(c.maxCost, p.l1)
	allowed := new(big.Int).Div(budget, new(big.Int).SetUint64(p.gas)) // the highest fee cap the cost cap allows
	if budget.Sign() <= 0 || allowed.Cmp(head.BaseFee) < 0 {
		return p, ErrBaseFeeAboveCap
	}
	// Headroom: the first send stays under allowed / 1.125^bumpRoom, so each bump (+12.5%) still fits; bump n may rise to
	// allowed / 1.125^(bumpRoom - n), and the last one to the full cap. A restart cancel (scale > 1) has no headroom.
	remaining := c.bumpRoom
	if prev != nil {
		remaining = max(c.bumpRoom-(prev.Bumps+1), 0)
	}
	ceiling := allowed
	if scale == 1 {
		ceiling = headroom(allowed, remaining)
	}
	if ceiling.Cmp(head.BaseFee) < 0 {
		ceiling = allowed // the headroom would go under the base fee; the base fee itself fits the full cap
	}
	p.feeCap = suggestedCap
	if p.feeCap.Cmp(ceiling) > 0 {
		p.feeCap = ceiling
	}
	gap := new(big.Int).Sub(p.feeCap, head.BaseFee)
	p.tip = suggestedTip
	if p.tip.Cmp(gap) > 0 {
		p.tip = gap
	}
	if prev != nil {
		wantTip, wantCap := bump(prev.TipCap), bump(prev.FeeCap)
		if wantCap.Cmp(allowed) > 0 || wantTip.Cmp(allowed) > 0 {
			return p, ErrCostCap
		}
		if wantCap.Cmp(p.feeCap) > 0 {
			p.feeCap = wantCap
		}
		if wantTip.Cmp(p.tip) > 0 {
			p.tip = wantTip
		}
		if p.tip.Cmp(p.feeCap) > 0 {
			p.feeCap = new(big.Int).Set(p.tip)
		}
		p.bumps = prev.Bumps + 1
	}
	return p, nil
}

// sendPlan signs and sends a planned transaction at p.nonce.
func (c *RealChain) sendPlan(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error) {
	tx, err := c.draft(p, p.tip, p.feeCap)
	if err != nil {
		return Sent{}, err
	}
	sent := Sent{Hash: tx.Hash(), Nonce: p.nonce, TipCap: p.tip, FeeCap: p.feeCap, Gas: p.gas, L1Fee: p.l1, BaseFee: p.baseFee, Bumps: p.bumps}
	err = e.SendTransaction(ctx, tx)
	if err == nil {
		return sent, nil
	}
	refusal := clearRefusal(err)
	if refusal == nonceTooLow {
		// The nonce is used on chain. If the transaction there is this very one, it is ours and mined: track it.
		r, rerr := e.TransactionReceipt(ctx, sent.Hash)
		switch {
		case rerr == nil && r != nil:
			return sent, nil // the keeper reads its receipt next
		case errors.Is(rerr, ethereum.NotFound):
			c.unpin(p.nonce)   // the nonce is used on chain: a pin at or under it has passed
			return Sent{}, err // another transaction used the nonce: this one was not taken
		default:
			return sent, &UnconfirmedSend{Sent: sent, Err: err} // unknown: it may be ours and mined
		}
	}
	if refusal != "" {
		c.pinAt(p.nonce)
		return Sent{}, err // the node checked the transaction and did not take it
	}
	// A timeout, a reset, an internal error, "already known" or any other answer: the node may have kept the transaction. The
	// hash is known (it is signed here), so the caller tracks it at this nonce and never sends at the next one while it is
	// unresolved; the backup node is not tried (see do).
	return sent, &UnconfirmedSend{Sent: sent, Err: err}
}

const nonceTooLow = "nonce too low"

// clearRefusals are the pool's answers that prove a sent transaction was not taken: the node validates a transaction before it
// adds it to the pool, and these are validation failures (go-ethereum core/txpool/validation.go and legacypool, the texts of
// core.Err* and txpool.Err*; op-geth on Base uses the same texts). Each is the start of the node's message, which may add
// details after a colon.
var clearRefusals = []string{
	"insufficient funds",                  // core.ErrInsufficientFunds(ForTransfer): the balance check failed
	"transaction underpriced",             // txpool.ErrUnderpriced: the pool is full of better-paying transactions
	"replacement transaction underpriced", // txpool.ErrReplaceUnderpriced: the old transaction at the nonce stays
	"transaction gas price below minimum", // txpool.ErrTxGasPriceTooLow: under the node's minimum tip
	"intrinsic gas too low",               // core.ErrIntrinsicGas: the gas limit is under the intrinsic gas (21,000 plus the call data)
	nonceTooLow,                           // core.ErrNonceTooLow: a mined transaction used the nonce (sendPlan reads the receipt first)
	// core.ErrFeeCapTooLow comes from execution (core/state_transition.go), not from the pool: some nodes check it on entry in
	// a base fee spike. It is a refusal so that the next try plans fresh fees from the new head; if a node did keep the
	// transaction, the pin (pinAt) keeps the next send at the same nonce, so the cost is a replacement, never a second protect.
	"max fee per gas less than block base fee",
}

// clearRefusal gives the entry of clearRefusals that err is, or "". Only a JSON-RPC answer counts: an HTTP failure is not an
// answer from the node's pool. Any other text, even one that names a refusal later on, is not a clear refusal.
func clearRefusal(err error) string {
	var answer rpc.Error
	var httpErr rpc.HTTPError
	if !errors.As(err, &answer) || errors.As(err, &httpErr) {
		return ""
	}
	msg := strings.ToLower(strings.TrimSpace(answer.Error()))
	for _, r := range clearRefusals {
		if strings.HasPrefix(msg, r) {
			return r
		}
	}
	return ""
}

// pinAt records a clear refusal at nonce n. A refusal proves only that the node that answered did not take the transaction: behind
// a load balancer another backend may hold it, and its pending count then says n+1. So the next Send stays at n (the lower pin
// wins) until the latest nonce passes it: a wrong refusal then costs a replacement at n, never a second protect at n+1.
func (c *RealChain) pinAt(n uint64) {
	c.pinMu.Lock()
	defer c.pinMu.Unlock()
	if !c.pinned || n < c.pin {
		c.pin, c.pinned = n, true
	}
}

// unpin clears a pin at or under n: nonce n is used on chain.
func (c *RealChain) unpin(n uint64) {
	c.pinMu.Lock()
	defer c.pinMu.Unlock()
	if c.pinned && c.pin <= n {
		c.pinned = false
	}
}

// nextNonce is the nonce of a new protect. With a pin at n and the latest (mined) nonce <= n, it is n; once the latest nonce
// passes n (our transaction or another mined there), the pin clears and it is the node's pending count. The pin lives in memory:
// a restart starts without one, and restart recovery cancels any nonce the pending count shows above the latest.
func (c *RealChain) nextNonce(ctx context.Context, e *ethclient.Client) (uint64, error) {
	c.pinMu.Lock()
	pin, pinned := c.pin, c.pinned
	c.pinMu.Unlock()
	if pinned {
		latest, err := e.NonceAt(ctx, c.from, nil)
		if err != nil {
			return 0, err
		}
		if latest <= pin {
			return pin, nil
		}
		c.unpin(latest - 1)
	}
	return e.PendingNonceAt(ctx, c.from)
}

// UnconfirmedSend is a send whose answer does not prove the node refused it (a timeout, a reset, an internal error, any answer
// not in clearRefusals): the node may or may not hold the signed transaction. Sent carries its hash and nonce.
type UnconfirmedSend struct {
	Sent Sent
	Err  error
}

func (u *UnconfirmedSend) Error() string { return "the send was not confirmed: " + u.Err.Error() }
func (u *UnconfirmedSend) Unwrap() error { return u.Err }

// withPlan plans on a node and runs f; a cap or L1 refusal is not retried on the backup node.
func (c *RealChain) withPlan(ctx context.Context, prev *Sent, scale int64, to common.Address, data []byte, transfer bool, f func(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error)) (Sent, error) {
	var out Sent
	var refused error
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) error {
		p, err := c.plan(ctx, e, prev, scale, to, data, transfer)
		if errors.Is(err, ErrCostCap) || errors.Is(err, ErrL1FeeUnreadable) {
			refused = err
			return nil
		}
		if err != nil {
			return err
		}
		out, err = f(ctx, e, p)
		return err
	})
	if err != nil {
		var u *UnconfirmedSend
		if errors.As(err, &u) {
			return u.Sent, err
		}
		return Sent{}, err
	}
	if refused != nil {
		return Sent{}, refused
	}
	return out, nil
}

// Send signs and sends protect. The nonce comes from the node's pending count, or from the pin of a clear refusal (see
// nextNonce); the keeper tracks one protect at a time, so it never sends above a pending one (see Keeper).
func (c *RealChain) Send(ctx context.Context, b common.Address, zeroTip bool, maxRepay *big.Int) (Sent, error) {
	data, err := c.protectData(b, zeroTip, maxRepay)
	if err != nil {
		return Sent{}, err
	}
	return c.withPlan(ctx, nil, 1, c.cfg.Guard, data, false, func(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error) {
		c.mu.Lock()
		defer c.mu.Unlock()
		nonce, err := c.nextNonce(ctx, e)
		if err != nil {
			return Sent{}, err
		}
		p.nonce = nonce
		return c.sendPlan(ctx, e, p)
	})
}

func (c *RealChain) Replace(ctx context.Context, prev Sent, b common.Address, zeroTip bool, maxRepay *big.Int) (Sent, error) {
	data, err := c.protectData(b, zeroTip, maxRepay)
	if err != nil {
		return Sent{}, err
	}
	return c.withPlan(ctx, &prev, 1, c.cfg.Guard, data, false, func(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error) {
		return c.sendPlan(ctx, e, p)
	})
}

// cancelGas is the gas of a plain transfer.
const cancelGas = 21_000

func (c *RealChain) Cancel(ctx context.Context, prev Sent) (Sent, error) {
	return c.withPlan(ctx, &prev, 1, c.from, nil, true, func(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error) {
		return c.sendPlan(ctx, e, p)
	})
}

func (c *RealChain) CancelNonce(ctx context.Context, nonce uint64, attempt int) (Sent, error) {
	return c.withPlan(ctx, nil, int64(2)<<attempt, c.from, nil, true, func(ctx context.Context, e *ethclient.Client, p txPlan) (Sent, error) {
		p.nonce = nonce
		return c.sendPlan(ctx, e, p)
	})
}

func (c *RealChain) Receipt(ctx context.Context, hash common.Hash) (*Receipt, error) {
	var r *types.Receipt
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		r, err = e.TransactionReceipt(ctx, hash)
		if errors.Is(err, ethereum.NotFound) {
			r, err = nil, nil
		}
		return
	})
	if err != nil || r == nil {
		return nil, err
	}
	return &Receipt{Success: r.Status == types.ReceiptStatusSuccessful}, nil
}

func (c *RealChain) Known(ctx context.Context, hash common.Hash) (bool, error) {
	known := false
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) error {
		tx, _, err := e.TransactionByHash(ctx, hash)
		if errors.Is(err, ethereum.NotFound) {
			known = false
			return nil
		}
		known = tx != nil
		return err
	})
	return known, err
}

func (c *RealChain) Nonces(ctx context.Context) (latest, pending uint64, err error) {
	err = c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) error {
		var err error
		if latest, err = e.NonceAt(ctx, c.from, nil); err != nil {
			return err
		}
		pending, err = e.PendingNonceAt(ctx, c.from)
		return err
	})
	return
}

// Cleared: see Chain. Everything is read from one node (c.do runs the whole function on one), at the block of the head it returns.
func (c *RealChain) Cleared(ctx context.Context, nonce uint64, hashes []common.Hash) (Head, bool, error) {
	var h Head
	cleared := false
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) error {
		cleared = false
		hd, err := e.HeaderByNumber(ctx, nil)
		if err != nil {
			return err
		}
		h = Head{Number: hd.Number.Uint64(), Time: hd.Time}
		latest, err := e.NonceAt(ctx, c.from, hd.Number)
		if err != nil {
			return err
		}
		if latest <= nonce {
			return nil
		}
		for _, x := range hashes {
			if _, err := e.TransactionReceipt(ctx, x); err == nil {
				return nil // a receipt: not cleared (the normal read finishes it)
			} else if !errors.Is(err, ethereum.NotFound) {
				return err // an error or a timeout is never "not found"
			}
			if _, _, err := e.TransactionByHash(ctx, x); err == nil {
				return nil
			} else if !errors.Is(err, ethereum.NotFound) {
				return err
			}
		}
		cleared = true
		return nil
	})
	if err != nil {
		return Head{}, false, err
	}
	return h, cleared, nil
}

func (c *RealChain) Balance(ctx context.Context) (*big.Int, error) {
	var bal *big.Int
	err := c.do(ctx, func(ctx context.Context, e *ethclient.Client, _ *rpc.Client) (err error) {
		bal, err = e.BalanceAt(ctx, c.from, nil)
		return
	})
	return bal, err
}

var _ Chain = (*RealChain)(nil)

// headroom is v / 1.125^n, rounded down.
func headroom(v *big.Int, n int) *big.Int {
	out := new(big.Int).Set(v)
	for range n {
		out.Mul(out, big.NewInt(1000))
		out.Div(out, big.NewInt(1125))
	}
	return out
}
