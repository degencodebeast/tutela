package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"regexp"
	"strconv"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/ethclient"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"tutela/backend/internal/rpcerr"
)

// WaitKind says which normal wait holds the guard back.
type WaitKind string

const (
	// WaitCooldown: a protect reached the target less than the full cooldown ago.
	WaitCooldown WaitKind = "cooldown"
	// WaitWindow: this window's volume budget is used.
	WaitWindow WaitKind = "window"
)

// Wait is a normal wait: the guard refused with InCooldown or WindowBudgetUsed. It is not a fault.
type Wait struct {
	Kind WaitKind
	// EndsAt is the Unix time the guard can act again: the cooldown end, or the end of the window.
	EndsAt uint64
	// BudgetLeft is the repay the window still allows, in USDC units (WaitWindow only).
	BudgetLeft *big.Int
}

// waitEndsAt is the argument of InCooldown: "endsAt=<digits>" (the decoder's form) or the bare digits.
var waitEndsAt = regexp.MustCompile(`^(?:endsAt=)?([0-9]+)$`)

// parseWait reads the guard's decoded refusal. ok is false for a refusal that is not a normal wait. A refusal that names a
// wait but whose value cannot be read is an error: the page must not show it as on, off or stuck.
func parseWait(reason string) (kind WaitKind, endsAt uint64, ok bool, err error) {
	if strings.HasPrefix(reason, "WindowBudgetUsed(") {
		return WaitWindow, 0, true, nil
	}
	args, found := strings.CutPrefix(reason, "InCooldown(")
	if !found {
		return "", 0, false, nil
	}
	m := waitEndsAt.FindStringSubmatch(strings.TrimSuffix(args, ")"))
	if m == nil || !strings.HasSuffix(args, ")") {
		return "", 0, false, errors.New("the cooldown refusal cannot be read")
	}
	end, err := strconv.ParseUint(m[1], 10, 64)
	if err != nil {
		return "", 0, false, errors.New("the cooldown end cannot be read")
	}
	return WaitCooldown, end, true, nil
}

func windowEnd(windowStart, window *big.Int) uint64 {
	return new(big.Int).Add(windowStart, window).Uint64()
}

// ReadWait turns the guard's refusal into a wait. A window wait reads the borrower's budget from the contract: when the
// window started, how long a window is, and the budget left. The three reads use one block number (the head, read once),
// so a window that rolls between the calls cannot show a past end with the full budget.
func (r *Reader) ReadWait(ctx context.Context, borrower common.Address, reason string) (*Wait, error) {
	kind, endsAt, ok, err := parseWait(reason)
	if err != nil {
		return nil, err
	}
	if !ok {
		return nil, nil
	}
	if kind == WaitCooldown {
		return &Wait{Kind: WaitCooldown, EndsAt: endsAt}, nil
	}
	eth, cfg := r.eth, r.cfg
	head, err := eth.BlockNumber(ctx)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	at := new(big.Int).SetUint64(head)
	out, err := callABIAt(ctx, eth, cfg.GuardABI, cfg.Guard, at, "budgetOf", borrower)
	if err != nil {
		return nil, fmt.Errorf("budget: %w", err)
	}
	start, err := budgetWindowStart(out)
	if err != nil {
		return nil, err
	}
	window, err := uintAt(ctx, eth, cfg.GuardABI, cfg.Guard, at, "BUDGET_WINDOW")
	if err != nil {
		return nil, fmt.Errorf("budget window: %w", err)
	}
	left, err := uintAt(ctx, eth, cfg.GuardABI, cfg.Guard, at, "budgetLeft", borrower)
	if err != nil {
		return nil, fmt.Errorf("budget left: %w", err)
	}
	return &Wait{Kind: WaitWindow, EndsAt: windowEnd(start, window), BudgetLeft: left}, nil
}

func uintAt(ctx context.Context, eth *ethclient.Client, a abi.ABI, to common.Address, block *big.Int, method string, args ...any) (*big.Int, error) {
	out, err := callABIAt(ctx, eth, a, to, block, method, args...)
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

func callABIAt(ctx context.Context, eth *ethclient.Client, a abi.ABI, to common.Address, block *big.Int, method string, args ...any) ([]any, error) {
	input, err := a.Pack(method, args...)
	if err != nil {
		return nil, err
	}
	out, err := eth.CallContract(ctx, ethereum.CallMsg{To: &to, Data: input}, block)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	return a.Unpack(method, out)
}

// budgetWindowStart is the windowStart member of the Budget struct that budgetOf returns.
func budgetWindowStart(out []any) (*big.Int, error) {
	if len(out) != 1 {
		return nil, fmt.Errorf("budgetOf returned %d values", len(out))
	}
	budget := abi.ConvertType(out[0], new(struct {
		WindowStart    *big.Int
		RepaidInWindow *big.Int
		CooldownEnds   *big.Int
	})).(*struct {
		WindowStart    *big.Int
		RepaidInWindow *big.Int
		CooldownEnds   *big.Int
	})
	return budget.WindowStart, nil
}
