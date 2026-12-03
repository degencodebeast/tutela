package keeper

import (
	"context"
	"crypto/ecdsa"
	"errors"
	"fmt"
	"math/big"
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

// DefaultGasLimit is the gas limit of every protect (the real one uses up to about 4 million at a slice cap).
const DefaultGasLimit = 5_000_000

// RealChain reads and writes the real guard through one or two RPC nodes and signs with the keeper's key.
type RealChain struct {
	clients  []*rpc.Client
	cfg      config.Config
	key      *ecdsa.PrivateKey
	from     common.Address
	suffix   []byte
	chainID  *big.Int
	gasLimit uint64
	waitCap  time.Duration

	mu         sync.Mutex
	active     int
	nonce      uint64
	nonceKnown bool
}

// NewChain makes the real chain. clients[0] is the main node; a second one is the backup. The Builder Code suffix
// comes from the shared config.
func NewChain(ctx context.Context, clients []*rpc.Client, cfg config.Config, key *ecdsa.PrivateKey, gasLimit uint64) (*RealChain, error) {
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
	if gasLimit == 0 {
		gasLimit = DefaultGasLimit
	}
	c := &RealChain{clients: clients, cfg: cfg, key: key, from: crypto.PubkeyToAddress(key.PublicKey), suffix: suffix, gasLimit: gasLimit, waitCap: 60 * time.Second}
	var id *big.Int
	if err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) { id, err = e.ChainID(ctx); return }); err != nil {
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
// Every error that reaches here is a failure to read the chain: refusals come back as results, not errors.
func (c *RealChain) do(ctx context.Context, fn func(*ethclient.Client, *rpc.Client) error) error {
	c.mu.Lock()
	first := c.active
	c.mu.Unlock()
	var err error
	for i := range c.clients {
		idx := (first + i) % len(c.clients)
		cl := c.clients[idx]
		if err = fn(ethclient.NewClient(cl), cl); err == nil {
			c.mu.Lock()
			c.active = idx
			c.mu.Unlock()
			return nil
		}
		if ctx.Err() != nil {
			break
		}
	}
	return rpcerr.Safe(err)
}

func (c *RealChain) Head(ctx context.Context) (Head, error) {
	var h *types.Header
	err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) { h, err = e.HeaderByNumber(ctx, nil); return })
	if err != nil {
		return Head{}, err
	}
	c.mu.Lock()
	c.nonceKnown = false // a new cycle starts from the node's pending nonce
	c.mu.Unlock()
	return Head{Number: h.Number.Uint64(), Time: h.Time}, nil
}

func (c *RealChain) DeployBlock() uint64 { return c.cfg.DeployBlock }

func (c *RealChain) RuleEvents(ctx context.Context, from, to uint64) ([]RuleEvent, error) {
	set, revoked := c.cfg.GuardABI.Events["RuleSet"], c.cfg.GuardABI.Events["Revoked"]
	var logs []types.Log
	err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
		logs, err = e.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from), ToBlock: new(big.Int).SetUint64(to),
			Addresses: []common.Address{c.cfg.Guard}, Topics: [][]common.Hash{{set.ID, revoked.ID}},
		})
		return
	})
	if err != nil {
		return nil, err
	}
	out := make([]RuleEvent, 0, len(logs))
	for _, l := range logs {
		if len(l.Topics) < 2 {
			return nil, errors.New("a rule log has no borrower topic")
		}
		out = append(out, RuleEvent{Borrower: common.BytesToAddress(l.Topics[1].Bytes()), Revoked: l.Topics[0] == revoked.ID})
	}
	return out, nil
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
		err = c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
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
	if err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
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
	err := c.do(ctx, func(_ *ethclient.Client, cl *rpc.Client) (err error) {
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
	if err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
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
	if err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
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
	})
	return Plan{Repay: plan.Repay, Tip: plan.Tip}, res, nil
}

func (c *RealChain) Simulate(ctx context.Context, b common.Address, zeroTip bool, maxRepay *big.Int) (loan.SimResult, error) {
	data, err := c.protectData(b, zeroTip, maxRepay)
	if err != nil {
		return loan.SimResult{}, err
	}
	var res loan.SimResult
	err = c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
		res, err = loan.SimulateCall(ctx, e, &c.cfg.GuardABI, c.from, c.cfg.Guard, data)
		return
	})
	return res, err
}

// Send signs and sends protect with the next nonce. The nonce comes from the node's pending count once per cycle and
// counts up here, so two loans that cross in one block use two nonces.
func (c *RealChain) Send(ctx context.Context, b common.Address, zeroTip bool, maxRepay *big.Int) (common.Hash, error) {
	data, err := c.protectData(b, zeroTip, maxRepay)
	if err != nil {
		return common.Hash{}, err
	}
	var hash common.Hash
	err = c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) error {
		c.mu.Lock()
		defer c.mu.Unlock()
		if !c.nonceKnown {
			n, err := e.PendingNonceAt(ctx, c.from)
			if err != nil {
				return err
			}
			c.nonce, c.nonceKnown = n, true
		}
		head, err := e.HeaderByNumber(ctx, nil)
		if err != nil {
			return err
		}
		tip, err := e.SuggestGasTipCap(ctx)
		if err != nil {
			return err
		}
		feeCap := new(big.Int).Add(new(big.Int).Mul(head.BaseFee, big.NewInt(2)), tip)
		tx, err := types.SignNewTx(c.key, types.LatestSignerForChainID(c.chainID), &types.DynamicFeeTx{
			ChainID: c.chainID, Nonce: c.nonce, GasTipCap: tip, GasFeeCap: feeCap, Gas: c.gasLimit, To: &c.cfg.Guard, Data: data,
		})
		if err != nil {
			return err
		}
		if err := e.SendTransaction(ctx, tx); err != nil {
			c.nonceKnown = false
			return err
		}
		c.nonce++
		hash = tx.Hash()
		return nil
	})
	return hash, err
}

func (c *RealChain) Wait(ctx context.Context, hash common.Hash) (Receipt, error) {
	waitCtx, cancel := context.WithTimeout(ctx, c.waitCap)
	defer cancel()
	t := time.NewTicker(100 * time.Millisecond)
	defer t.Stop()
	for {
		var r *types.Receipt
		err := c.do(waitCtx, func(e *ethclient.Client, _ *rpc.Client) (err error) {
			r, err = e.TransactionReceipt(waitCtx, hash)
			if errors.Is(err, ethereum.NotFound) {
				return nil
			}
			return
		})
		if err != nil {
			return Receipt{}, err
		}
		if r != nil {
			return Receipt{Success: r.Status == types.ReceiptStatusSuccessful}, nil
		}
		select {
		case <-waitCtx.Done():
			return Receipt{}, fmt.Errorf("no receipt for %s: %w", hash.Hex(), waitCtx.Err())
		case <-t.C:
		}
	}
}

func (c *RealChain) Balance(ctx context.Context) (*big.Int, error) {
	var bal *big.Int
	err := c.do(ctx, func(e *ethclient.Client, _ *rpc.Client) (err error) { bal, err = e.BalanceAt(ctx, c.from, nil); return })
	return bal, err
}

var _ Chain = (*RealChain)(nil)
