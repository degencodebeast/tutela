package loan

import (
	"context"
	"fmt"
	"math/big"
	"strconv"
	"strings"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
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

// parseWait reads the guard's decoded refusal. ok is false for any refusal that is not a normal wait.
func parseWait(reason string) (kind WaitKind, endsAt uint64, ok bool) {
	if strings.HasPrefix(reason, "WindowBudgetUsed(") {
		return WaitWindow, 0, true
	}
	if args, found := strings.CutPrefix(reason, "InCooldown("); found {
		end, err := strconv.ParseUint(strings.TrimPrefix(strings.TrimSuffix(args, ")"), "endsAt="), 10, 64)
		if err != nil {
			return "", 0, false
		}
		return WaitCooldown, end, true
	}
	return "", 0, false
}

func windowEnd(windowStart, window *big.Int) uint64 {
	return new(big.Int).Add(windowStart, window).Uint64()
}

// readWait turns the guard's refusal into a wait. A window wait reads the borrower's budget from the contract: when the
// window started, how long a window is, and the budget left now.
func (r *Reader) readWait(ctx context.Context, borrower common.Address, reason string) (*Wait, error) {
	kind, endsAt, ok := parseWait(reason)
	if !ok {
		return nil, nil
	}
	if kind == WaitCooldown {
		return &Wait{Kind: WaitCooldown, EndsAt: endsAt}, nil
	}
	eth, cfg := r.eth, r.cfg
	out, err := callABI(ctx, eth, cfg.GuardABI, cfg.Guard, "budgetOf", borrower)
	if err != nil {
		return nil, fmt.Errorf("budget: %w", err)
	}
	start, err := budgetWindowStart(out)
	if err != nil {
		return nil, err
	}
	window, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "BUDGET_WINDOW")
	if err != nil {
		return nil, fmt.Errorf("budget window: %w", err)
	}
	left, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "budgetLeft", borrower)
	if err != nil {
		return nil, fmt.Errorf("budget left: %w", err)
	}
	return &Wait{Kind: WaitWindow, EndsAt: windowEnd(start, window), BudgetLeft: left}, nil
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
