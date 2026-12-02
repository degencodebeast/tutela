package loan

import "math/big"

// StatusKind is the guard status the loan page shows. Order of the checks in Status is the order of the
// ticket: the first that holds wins, and StatusOn shows only when none of the others hold.
type StatusKind string

const (
	StatusOff              StatusKind = "off"
	StatusStopped          StatusKind = "stopped"
	StatusApprovalsRemoved StatusKind = "approvalsRemoved"
	StatusNotEnoughStock   StatusKind = "notEnoughStock"
	StatusAllowanceTooLow  StatusKind = "allowanceTooLow"
	StatusStockPaused      StatusKind = "stockPaused"
	StatusPricesTooOld     StatusKind = "pricesTooOld"
	StatusStuck            StatusKind = "stuck"
	StatusOn               StatusKind = "on"
)

// StatusInput holds the reads the status needs. Amounts are token units of the guarded stock.
type StatusInput struct {
	RuleActive    bool
	GiverApproved bool
	TakerApproved bool
	AllowanceLeft *big.Int
	Supplied      *big.Int
	MinSlice      *big.Int
	// PausedStock names a paused collateral reserve of the loan, or "".
	PausedStock string
	// OldFeedStock names a collateral stock whose feed passed 25 hours, or "".
	OldFeedStock string
	// StuckReason is another market cause (a price check or a fee spike) that stops protect, or "".
	StuckReason string
}

// StatusResult is the status and the stock that caused a market status.
type StatusResult struct {
	Kind StatusKind
	// Stock is the symbol behind StatusStockPaused and StatusPricesTooOld.
	Stock string
}

// Status picks the guard status. A missing amount counts as 0.
func Status(in StatusInput) StatusResult {
	switch {
	case !in.RuleActive:
		return StatusResult{Kind: StatusOff}
	case isZero(in.AllowanceLeft):
		return StatusResult{Kind: StatusStopped}
	case !in.GiverApproved || !in.TakerApproved:
		return StatusResult{Kind: StatusApprovalsRemoved}
	case less(in.Supplied, in.MinSlice):
		return StatusResult{Kind: StatusNotEnoughStock}
	case less(in.AllowanceLeft, in.MinSlice):
		return StatusResult{Kind: StatusAllowanceTooLow}
	case in.PausedStock != "":
		return StatusResult{Kind: StatusStockPaused, Stock: in.PausedStock}
	case in.OldFeedStock != "":
		return StatusResult{Kind: StatusPricesTooOld, Stock: in.OldFeedStock}
	case in.StuckReason != "":
		return StatusResult{Kind: StatusStuck}
	}
	return StatusResult{Kind: StatusOn}
}

func isZero(v *big.Int) bool { return v == nil || v.Sign() == 0 }

func less(v, bound *big.Int) bool {
	if bound == nil {
		return false
	}
	if v == nil {
		return bound.Sign() > 0
	}
	return v.Cmp(bound) < 0
}

// Guard constants the page mirrors from TutelaGuard (spec 4.4): the set minimum repay (5 USDC), the fee and
// the largest tip share in basis points, and the band the slice is sized with.
const (
	minRepayUnits = 5_000_000
	feeBps        = 10
	tipMaxBps     = 200
	bandBps       = 250
	bps           = 10_000
)

// MinSlice is the stock the guard withdraws for the smallest repay it accepts: min(5 USDC, live debt) plus
// the fee and the largest tip, widened by the band, at the Aave oracle prices (8 decimals), rounded up. It
// mirrors TutelaGuard._withdrawFor with the same placeholder band, so the page and the contract agree.
func MinSlice(liveDebt, usdcPrice, stockPrice, usdcUnit, stockUnit *big.Int) *big.Int {
	repay := new(big.Int).Set(liveDebt)
	if repay.Cmp(big.NewInt(minRepayUnits)) > 0 {
		repay.SetInt64(minRepayUnits)
	}
	need := new(big.Int).Add(repay, new(big.Int).Div(new(big.Int).Mul(repay, big.NewInt(feeBps)), big.NewInt(bps)))
	need.Add(need, new(big.Int).Div(new(big.Int).Mul(repay, big.NewInt(tipMaxBps)), big.NewInt(bps)))
	num := new(big.Int).Mul(need, usdcPrice)
	num.Mul(num, stockUnit).Mul(num, big.NewInt(bps))
	den := new(big.Int).Mul(stockPrice, usdcUnit)
	den.Mul(den, big.NewInt(bps-bandBps))
	q, r := new(big.Int).DivMod(num, den, new(big.Int))
	if r.Sign() != 0 {
		q.Add(q, big.NewInt(1))
	}
	return q
}
