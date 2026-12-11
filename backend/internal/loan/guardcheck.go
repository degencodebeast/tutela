package loan

import (
	"context"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
)

var blockNumberABI = mustABI(`[{"type":"function","name":"getBlockNumber","stateMutability":"view","inputs":[],"outputs":[{"name":"blockNumber","type":"uint256"}]}]`)

// GuardCheck is the small read an open loan tab makes between two full guard reads: the loan's position at one block. A rescue, a repay
// or a borrow changes it; the tab then makes a full guard read at once.
type GuardCheck struct {
	Block        uint64
	HasLoan      bool
	HealthFactor *big.Int // nil without a loan
	DebtUnits    *big.Int // USDC units
}

// ReadGuardCheck reads the block number, the account data and the USDC debt in ONE aggregate3 call at "latest": one node request, and
// every figure from the one block the call ran at (Multicall3's own getBlockNumber names it).
func (r *Reader) ReadGuardCheck(ctx context.Context, borrower common.Address) (GuardCheck, error) {
	answers, err := ReadAll(ctx, r.eth, []Read{
		{To: multicall3, ABI: blockNumberABI, Method: "getBlockNumber"},
		{To: r.cfg.Spoke, ABI: SpokeABI, Method: "getUserAccountData", Args: []any{borrower}},
		{To: r.cfg.Spoke, ABI: positionsABI, Method: "getUserTotalDebt", Args: []any{big.NewInt(usdcReserve), borrower}},
	})
	if err != nil {
		return GuardCheck{}, fmt.Errorf("guard check: %w", err)
	}
	for _, a := range answers {
		if a.Err != nil {
			return GuardCheck{}, fmt.Errorf("guard check: %w", a.Err)
		}
	}
	data := *abi.ConvertType(answers[1].Out[0], new(AccountData)).(*AccountData)
	c := GuardCheck{Block: answers[0].Out[0].(*big.Int).Uint64(), HasLoan: data.BorrowCount.Sign() > 0, DebtUnits: answers[2].Out[0].(*big.Int)}
	if c.HasLoan {
		c.HealthFactor = data.HealthFactor
	}
	return c, nil
}
