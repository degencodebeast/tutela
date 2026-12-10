// Package keeper is the Tutela keeper: it watches every loan with an active rule, simulates protect, sends it
// when the simulation passes, and raises alerts. Decisions live in Keeper and read the chain through Chain, so the
// scenarios of the decision rules run against a scripted chain and against the real guard on a fork.
package keeper

import (
	"context"
	"errors"
	"math/big"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
)

// Head is the latest block: its number and its time. Every wait is measured in block time, as the guard does.
type Head struct {
	Number uint64
	Time   uint64
}

// RuleEvent is one RuleSet (Revoked false) or Revoked event of the guard, in log order.
type RuleEvent struct {
	Borrower common.Address
	Revoked  bool
	// Block is the block of the log (0: unknown): a log above the scan cursor is new, one below it is a re-read of the overlap.
	Block uint64
}

// LoanRead is one watched loan as read in the block's single batched call. Active is the guard's rule flag.
type LoanRead struct {
	Borrower     common.Address
	Active       bool
	HasLoan      bool
	HealthFactor *big.Int
	Trigger      *big.Int
	ReadOK       bool
}

// Params are the guard values the decisions use, read from the guard each time (the owner can change the minimum tip).
type Params struct {
	MinRepay     *big.Int // USDC units
	MinTip       *big.Int
	BudgetWindow uint64 // seconds
	TwapWindow   uint64 // seconds
}

// Budget is the guard's per-borrower budget record (budgetOf).
type Budget struct {
	WindowStart  uint64
	CooldownEnds uint64
}

// BorrowerRead is what a loan under its trigger needs besides the batched health read: the guard status from the
// direct reads of both approvals and the Taker allowance (never from previewProtect or ruleOf.active), and the budget.
type BorrowerRead struct {
	Status     loan.StatusKind
	Stock      string
	Budget     Budget
	BudgetLeft *big.Int
}

// Plan is the guard's preview of one protect: the repay and the tip it would pay.
type Plan struct {
	Repay *big.Int
	Tip   *big.Int
	// RestToWallet: the guarded stock's reserve is frozen, so the unsold rest goes to the borrower's wallet.
	RestToWallet bool
}

// Receipt is the outcome of a mined transaction.
type Receipt struct{ Success bool }

// Sent is one signed transaction the keeper put on the network: its hash, its nonce and the two fee values it was signed
// with. A replacement at the same nonce must carry higher fees than these.
type Sent struct {
	Hash   common.Hash
	Nonce  uint64
	TipCap *big.Int
	FeeCap *big.Int
	// For the log: the gas limit, Base's L1 data fee and the base fee at the time of signing.
	Gas     uint64
	Bumps   int // how many times this nonce has been replaced
	L1Fee   *big.Int
	BaseFee *big.Int
}

// ErrCostCap means a transaction would cost more than the keeper's cap (gas x fee cap, in wei).
var ErrCostCap = errors.New("the total cost of the transaction would pass the cost cap")

// Chain is everything the keeper reads and writes. The real one (NewChain) talks to one or two RPC nodes and signs
// with the key file; a test can script another.
type Chain interface {
	Head(ctx context.Context) (Head, error)
	// DeployBlock is where the first scan for rules starts.
	DeployBlock() uint64
	// RuleEvents reads the guard's rule logs in [from, to]. covered is the last block it really read: never above the head of the
	// node that answered (a node behind answers a range above its head with no logs and no error), and below to when the node
	// limits the range. covered < from means nothing at or above from can be read yet.
	RuleEvents(ctx context.Context, from, to uint64) (events []RuleEvent, covered uint64, err error)
	// Loans reads health factor and rule of every borrower in one batched call.
	Loans(ctx context.Context, borrowers []common.Address) ([]LoanRead, error)
	Params(ctx context.Context) (Params, error)
	Borrower(ctx context.Context, borrower common.Address) (BorrowerRead, error)
	// Preview is previewProtect(borrower, zeroTip, maxRepay). A refusal comes back in the SimResult.
	Preview(ctx context.Context, borrower common.Address, zeroTip bool, maxRepay *big.Int) (Plan, loan.SimResult, error)
	// Simulate is the protect call itself as an eth_call, with the same call data Send sends.
	Simulate(ctx context.Context, borrower common.Address, zeroTip bool, maxRepay *big.Int) (loan.SimResult, error)
	// Send signs and sends protect with the account's next nonce.
	Send(ctx context.Context, borrower common.Address, zeroTip bool, maxRepay *big.Int) (Sent, error)
	// Replace sends protect again at the SAME nonce as prev, with both fees raised (at least 12.5%). ErrCostCap if the total cost would pass the cap.
	Replace(ctx context.Context, prev Sent, borrower common.Address, zeroTip bool, maxRepay *big.Int) (Sent, error)
	// Cancel replaces prev at the same nonce with a zero-value transfer to the keeper's own account, fees raised.
	Cancel(ctx context.Context, prev Sent) (Sent, error)
	// CancelNonce sends such a transfer at a nonce whose transaction is unknown (restart). attempt 0 is the first try; each
	// later attempt doubles the fee.
	CancelNonce(ctx context.Context, nonce uint64, attempt int) (Sent, error)
	// Receipt reads one receipt without waiting: nil when the transaction is not mined.
	Receipt(ctx context.Context, hash common.Hash) (*Receipt, error)
	// Known says whether the node still has the transaction (in its pool or mined). A node can drop a pending transaction
	// whose fee cap falls under the base fee: then it is not known, there is no receipt, and the nonce has not moved.
	Known(ctx context.Context, hash common.Hash) (bool, error)
	// Nonces are the keeper account's latest and pending transaction counts.
	Nonces(ctx context.Context) (latest, pending uint64, err error)
	// Cleared says, from ONE node that also gives the head it returns, whether nonce is used on chain (the latest nonce is above it) and every
	// hash sent at it answers a clean "not found" (an error or a timeout is never that). Only then can no transaction of ours at that nonce land.
	Cleared(ctx context.Context, nonce uint64, hashes []common.Hash) (head Head, cleared bool, err error)
	// Balance is the keeper account's balance in wei.
	Balance(ctx context.Context) (*big.Int, error)
}
