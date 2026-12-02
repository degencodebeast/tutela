package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/health"
	"tutela/backend/internal/rpcerr"
)

// Actions the page can ask "health factor after" for.
const (
	ActionWithdraw = "withdraw"
	ActionRepay    = "repay"
)

// AfterView is the health factor now and after one withdraw or repay. Values are WAD; After is nil when the
// loan has no debt left.
type AfterView struct {
	HasLoan bool
	Now     *big.Int
	After   *big.Int
}

// ReadAfter computes the health factor after a withdraw of amount units of a stock (reserveID) or a repay of
// amount USDC units, from the spoke's reads. The collateral factors are the user's own config keys; a
// withdraw moves a user to each reserve's latest key, and every latest key equals key 0 at the pinned block
// (FORK_FACTS, Aave).
func (r *Reader) ReadAfter(ctx context.Context, borrower common.Address, action string, reserveID int, amount *big.Int) (AfterView, error) {
	if action != ActionWithdraw && action != ActionRepay {
		return AfterView{}, errors.New("unknown action")
	}
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return AfterView{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	if data.BorrowCount.Sign() == 0 {
		return AfterView{}, nil
	}
	collateral, debt, err := readPositions(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return AfterView{}, fmt.Errorf("positions: %w", rpcerr.Safe(err))
	}
	switch action {
	case ActionWithdraw:
		symbol, known := reserveSymbols[reserveID]
		if !known || reserveID == usdcReserve {
			return AfterView{}, errors.New("not a stock reserve")
		}
		collateral = health.Withdraw(collateral, symbol, amount)
	case ActionRepay:
		debt = health.Repay(debt, amount)
	}
	view := AfterView{HasLoan: true, Now: data.HealthFactor}
	if hf := health.HealthFactor(collateral, debt); hf != nil {
		view.After = floorWad(hf)
	}
	return view, nil
}

// floorWad turns a ratio into a WAD, rounded down: the page never shows a safer value than the real one.
func floorWad(r *big.Rat) *big.Int {
	wad := new(big.Int).Mul(r.Num(), big.NewInt(1e18))
	return wad.Div(wad, r.Denom())
}
