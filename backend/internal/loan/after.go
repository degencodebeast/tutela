package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/health"
	"tutela/backend/internal/nodeguard"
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
	// StockIsOnlyCollateral is true when the loan has exactly one collateral with a value and it is a stock (the loan as it is now; for a borrow, with the deposit).
	StockIsOnlyCollateral bool
	// SafeMax is, for a borrow question only, the most USDC units that can be borrowed on top of the debt and keep the health factor at
	// SafeMaxHF, from the same reads as After. Nil when the read does not give it.
	SafeMax *big.Int
}

// SafeMaxHF is the health factor the page's Safe max keeps: 1.41, one hundredth above the page limit of 1.40, so a tiny price move between
// the preview and the send does not get the borrow refused. The limit itself (1.40, in the server's route) does not change.
var SafeMaxHF = big.NewRat(141, 100)

// ReadAfter computes the health factor after a withdraw of amount units of a stock (reserveID) or a repay of
// amount USDC units, from the spoke's reads. The collateral factors are the user's own config keys; a
// withdraw moves a user to each reserve's latest key, and every latest key equals key 0 at the pinned block
// (FORK_FACTS, Aave).
func (r *Reader) ReadAfter(ctx context.Context, borrower common.Address, action string, reserveID int, amount *big.Int) (AfterView, error) {
	ctx = nodeguard.WithFresh(ctx) // the 1.40 check: the node is always asked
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
	only := health.OnlyStockCollateral(collateral) // the loan as it is now, before the withdraw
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
	view := AfterView{HasLoan: true, Now: data.HealthFactor, StockIsOnlyCollateral: only}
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

// ActionBorrow is the borrow screen's question: the health factor after an optional deposit and a borrow.
const ActionBorrow = "borrow"

// Deposit is the stock the borrower supplies in the same step as the borrow.
type Deposit struct {
	ReserveID int
	Amount    *big.Int
}

// IsStockReserve reports whether id is one of the configured stock reserves (spec 4.1): known, and not USDC.
func IsStockReserve(id int) bool {
	_, known := reserveSymbols[id]
	return known && id != USDCReserve
}

// ReadBorrowAfter computes the health factor after depositing deposit (when not nil) and borrowing amount USDC
// units, from the spoke's reads. A borrower with no loan has no Now. The deposit of a reserve the borrower does
// not hold yet uses the reserve's latest collateral factor, the factor a borrow moves a holder to.
func (r *Reader) ReadBorrowAfter(ctx context.Context, borrower common.Address, amount *big.Int, deposit *Deposit) (AfterView, error) {
	ctx = nodeguard.WithFresh(ctx) // the 1.40 check: the node is always asked
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return AfterView{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	collateral, debt, err := readPositions(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return AfterView{}, fmt.Errorf("positions: %w", rpcerr.Safe(err))
	}
	if deposit != nil {
		add, err := r.depositCollateral(ctx, deposit)
		if err != nil {
			return AfterView{}, fmt.Errorf("deposit: %w", rpcerr.Safe(err))
		}
		collateral = health.Supply(collateral, add)
	}
	view := AfterView{HasLoan: data.BorrowCount.Sign() > 0}
	if view.HasLoan {
		view.Now = data.HealthFactor
	}
	view.StockIsOnlyCollateral = health.OnlyStockCollateral(collateral)
	view.SafeMax = health.MaxBorrow(collateral, debt, SafeMaxHF)
	debt = health.Borrow(debt, amount)
	hf := health.HealthFactor(collateral, debt)
	if hf == nil {
		return view, nil
	}
	view.After = floorWad(hf)
	return view, nil
}

// depositCollateral is the collateral entry a deposit adds: price and latest collateral factor of the reserve.
func (r *Reader) depositCollateral(ctx context.Context, d *Deposit) (health.Collateral, error) {
	if !IsStockReserve(d.ReserveID) {
		return health.Collateral{}, errors.New("not a stock reserve")
	}
	oracleOut, err := call(ctx, r.eth, r.cfg.Spoke, "ORACLE")
	if err != nil {
		return health.Collateral{}, err
	}
	res, err := readReserve(ctx, r.eth, r.cfg.Spoke, d.ReserveID)
	if err != nil {
		return health.Collateral{}, err
	}
	cfgOut, err := call(ctx, r.eth, r.cfg.Spoke, "getDynamicReserveConfig", big.NewInt(int64(d.ReserveID)), res.DynamicConfigKey)
	if err != nil {
		return health.Collateral{}, err
	}
	cfg := *abi.ConvertType(cfgOut[0], new(dynamicConfig)).(*dynamicConfig)
	price, err := readPrice(ctx, r.eth, oracleOut[0].(common.Address), d.ReserveID)
	if err != nil {
		return health.Collateral{}, err
	}
	return health.Collateral{
		Symbol: reserveSymbols[d.ReserveID], Stock: true, Amount: d.Amount, Decimals: res.Decimals,
		PriceE8: price, FactorBps: cfg.CollateralFactor,
	}, nil
}
