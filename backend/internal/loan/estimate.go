package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/health"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/rpcerr"
)

// EstimateView is the setup estimate for one loan: what protect would do at the user's own trigger.
type EstimateView struct {
	health.Estimate
	StockSymbol   string
	StockDecimals uint8
	Trigger       *big.Int // WAD
	Target        *big.Int // WAD
}

var wad = new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)

// ReadEstimate plays one protect at the stock price where the loan reaches `trigger` (health factors in WAD), from
// Aave's collateral, prices and factors, the guard's own fee, tip bound and slice cap, and the stock pool's fee. The
// loan has no rule yet, so nothing here reads one. `allowance` (token units of the stock) caps the repay as the guard does; nil means none. A loan the estimate cannot play has a reason and no figures.
func (r *Reader) ReadEstimate(ctx context.Context, borrower common.Address, reserveID int, trigger, target, allowance *big.Int) (EstimateView, error) {
	symbol := ReserveSymbol(reserveID)
	if symbol == "" || reserveID == usdcReserve {
		return EstimateView{}, errors.New("not a stock reserve")
	}
	// A preview feeds no transaction: its reads may be shared for a moment with other previews (a slider drag asks again and again).
	ctx = nodeguard.WithPreview(ctx)
	in, err := r.ReadInputs(ctx, borrower)
	if err != nil {
		return EstimateView{}, err
	}
	view := EstimateView{StockSymbol: symbol, Trigger: trigger, Target: target}
	if !in.HasLoan {
		view.Reason = "this address has no loan"
		return view, nil
	}
	for _, c := range in.Collateral {
		if c.Symbol == symbol {
			view.StockDecimals = c.Decimals
		}
	}
	eth, cfg := r.eth, r.cfg
	fee, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "feeBps")
	if err != nil {
		return EstimateView{}, fmt.Errorf("fee: %w", rpcerr.Safe(err))
	}
	band, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "BAND_CEILING_BPS")
	if err != nil {
		return EstimateView{}, fmt.Errorf("band: %w", rpcerr.Safe(err))
	}
	var tip struct{ share, max, min, ceiling *big.Int }
	for name, dst := range map[string]**big.Int{"TIP_SHARE_BPS": &tip.share, "TIP_MAX_BPS": &tip.max, "minTip": &tip.min, "TIP_CEILING": &tip.ceiling} {
		if *dst, err = readUint(ctx, eth, cfg.GuardABI, cfg.Guard, name); err != nil {
			return EstimateView{}, fmt.Errorf("tip %s: %w", name, rpcerr.Safe(err))
		}
	}
	capUSDC, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "sliceCap", big.NewInt(int64(reserveID)))
	if err != nil {
		return EstimateView{}, fmt.Errorf("slice cap: %w", rpcerr.Safe(err))
	}
	if capUSDC.Sign() == 0 {
		view.Reason = "the guard is switched off for this stock"
		return view, nil
	}
	pool, err := readAddress(ctx, eth, cfg.GuardABI, cfg.Guard, "pool", big.NewInt(int64(reserveID)))
	if err != nil {
		return EstimateView{}, fmt.Errorf("pool: %w", rpcerr.Safe(err))
	}
	poolFee, err := readUint(ctx, eth, guardReadABI, pool, "fee")
	if err != nil {
		return EstimateView{}, fmt.Errorf("pool fee: %w", rpcerr.Safe(err))
	}
	minRepay, err := readUint(ctx, eth, cfg.GuardABI, cfg.Guard, "MIN_REPAY")
	if err != nil {
		return EstimateView{}, fmt.Errorf("minimum repay: %w", rpcerr.Safe(err))
	}
	params := health.ProtectParams{MinRepayUSDC: minRepay, AllowanceUnits: allowance,
		FeeBps: fee.Int64(), TipShareBps: tip.share.Int64(), TipMaxBps: tip.max.Int64(), MinTipUSDC: tip.min, TipCeilingUSDC: tip.ceiling,
		PoolFeePpm: poolFee.Int64(), BandCeilingBps: band.Int64(),
	}
	params.SliceCapUSDC = capUSDC
	view.Estimate = health.EstimateProtect(in.Collateral, in.Debt, symbol, new(big.Rat).SetFrac(trigger, wad), new(big.Rat).SetFrac(target, wad), params)
	if view.MinSlice != nil {
		view.Reason = fmt.Sprintf("the guard cannot act at this guard limit: it is below the smallest sale (%s %s)", trimDecimal(view.MinSlice.FloatString(int(view.StockDecimals))), symbol)
	}
	return view, nil
}

// trimDecimal drops trailing zeros of a decimal text, keeping at least two decimals.
func trimDecimal(s string) string {
	whole, frac, found := strings.Cut(s, ".")
	if !found {
		return s + ".00"
	}
	frac = strings.TrimRight(frac, "0")
	for len(frac) < 2 {
		frac += "0"
	}
	return whole + "." + frac
}
