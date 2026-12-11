package health

import "math/big"

// ProtectParams are the guard's own numbers that shape one protect, read live from the contract and the pool.
type ProtectParams struct {
	FeeBps int64
	// The tip is min(max(share x repay, MinTipUSDC), TipCeilingUSDC, TipMaxBps x repay), as the guard pays it to a caller
	// that asks for a tip. MinTipUSDC and TipCeilingUSDC are USDC units; nil means no minimum, no ceiling.
	TipShareBps    int64
	TipMaxBps      int64
	MinTipUSDC     *big.Int
	TipCeilingUSDC *big.Int
	// PoolFeePpm is the stock pool's fee. The estimate sells at the price at the trigger less this fee (a quote with no
	// price impact: the slice is small next to the pool).
	PoolFeePpm int64
	// BandCeilingBps is the guard's band ceiling. The guard sizes the repay as if the whole slice at the floor price (the
	// reference price less this band) were withdrawn; the unsold part goes back, so the health factor lands above the target.
	BandCeilingBps int64
	// MinRepayUSDC is the guard's minimum repay (USDC units). With AllowanceUnits it gives the minimum slice.
	MinRepayUSDC *big.Int
	// AllowanceUnits is the allowance of the guarded stock in token units; nil means none is set. The guard caps the repay by
	// the stock it may withdraw: the smaller of the allowance and the stock supplied.
	AllowanceUnits *big.Int
	// SliceCapUSDC is the stock's slice cap in USDC units; nil means no cap.
	SliceCapUSDC *big.Int
}

// Estimate is what one protect would do at the trigger. It is an estimate: the real protect reads live prices.
type Estimate struct {
	// Reason says why there is no estimate; empty when the figures are set.
	Reason string
	// MinSlice is the stock (whole tokens) of one minimum slice, set when the allowance is below it.
	MinSlice *big.Rat
	// PriceAtTrigger is the guarded stock's USD price at which the loan reaches the trigger, other collateral fixed.
	PriceAtTrigger *big.Rat
	RepayUSD       *big.Rat
	// StockSold is the stock (whole tokens) the sale takes at that price, with the fee, the largest tip and the pool fee.
	StockSold *big.Rat
	// HealthFactorAfter is where the loan lands: a little above the target, as the unsold part of the slice goes back.
	HealthFactorAfter *big.Rat
	Capped            bool
	// WholeLoan is true when the protect repays the whole debt (the dust rule, or a repay to the target that is as large as the debt). The loan
	// then has no health factor after, so HealthFactorAfter is nil.
	WholeLoan bool
}

// EstimateProtect plays one protect at the stock price where the loan's health factor equals `trigger`, the other
// collateral held fixed. The repay is the one that reaches `target` (the guard's formula, with the fee and the largest
// tip inside the sale), cut by the slice cap, the live debt and the stock supplied. Exact rational math; nothing here
// touches the chain.
func EstimateProtect(collateral []Collateral, debt Debt, symbol string, trigger, target *big.Rat, p ProtectParams) Estimate {
	debtUSD := new(big.Rat).Mul(scaled(debt.Units, debt.Decimals), usd(debt.PriceE8))
	if debtUSD.Sign() == 0 {
		return Estimate{Reason: "this loan has no debt"}
	}
	var guarded *Collateral
	others := new(big.Rat)
	for i, c := range collateral {
		if c.Symbol == symbol && c.Stock {
			guarded = &collateral[i]
			continue
		}
		value := new(big.Rat).Mul(scaled(c.Amount, c.Decimals), usd(c.PriceE8))
		others.Add(others, value.Mul(value, factor(c.FactorBps)))
	}
	if guarded == nil || guarded.Amount.Sign() == 0 || guarded.FactorBps == 0 {
		return Estimate{Reason: "the loan holds none of this stock as collateral"}
	}
	cf := factor(guarded.FactorBps)
	amount := scaled(guarded.Amount, guarded.Decimals)

	atTrigger := new(big.Rat).Mul(trigger, debtUSD)
	weightedStock := new(big.Rat).Sub(atTrigger, others)
	if weightedStock.Sign() <= 0 {
		return Estimate{Reason: "the loan stays above your trigger even if this stock falls to zero"}
	}
	price := weightedStock.Quo(weightedStock, new(big.Rat).Mul(amount, cf))

	// The tip depends on the repay, so the repay is solved with the tip held at its value for the last repay, until it
	// settles. With the tip t fixed, HF after = target gives r = (D (G - T) + cf t / (1 - pool fee)) / (G - cf k), where
	// k = (1 + fee) / (1 - pool fee). The tip in USD is the USDC amount: one USDC is one dollar here.
	poolKeep := new(big.Rat).Sub(big.NewRat(1, 1), big.NewRat(p.PoolFeePpm, 1_000_000))
	bandKeep := new(big.Rat).Sub(big.NewRat(1, 1), big.NewRat(p.BandCeilingBps, 10_000))
	k := new(big.Rat).Quo(new(big.Rat).Add(big.NewRat(1, 1), big.NewRat(p.FeeBps, 10_000)), bandKeep)
	denominator := new(big.Rat).Sub(target, new(big.Rat).Mul(cf, k))
	if denominator.Sign() <= 0 {
		return Estimate{Reason: "this target cannot be reached by selling this stock"}
	}
	tipFor := func(repay *big.Rat) *big.Rat {
		tip := new(big.Rat).Mul(repay, big.NewRat(p.TipShareBps, 10_000))
		if p.MinTipUSDC != nil {
			if floor := scaled(p.MinTipUSDC, debt.Decimals); tip.Cmp(floor) < 0 {
				tip = floor
			}
		}
		if p.TipCeilingUSDC != nil {
			if ceiling := scaled(p.TipCeilingUSDC, debt.Decimals); tip.Cmp(ceiling) > 0 {
				tip = ceiling
			}
		}
		if bound := new(big.Rat).Mul(repay, big.NewRat(p.TipMaxBps, 10_000)); tip.Cmp(bound) > 0 {
			tip = bound
		}
		return tip
	}
	solve := func(tip *big.Rat) *big.Rat {
		numerator := new(big.Rat).Sub(target, trigger)
		numerator.Mul(numerator, debtUSD)
		numerator.Add(numerator, new(big.Rat).Quo(new(big.Rat).Mul(cf, tip), bandKeep))
		return numerator.Quo(numerator, denominator)
	}
	repay := solve(new(big.Rat))
	for i := 0; i < 12; i++ {
		repay = solve(tipFor(repay))
	}
	toTarget := new(big.Rat).Set(repay)
	// The guard's limits on the repay (TutelaGuard._plan): the live debt, the slice cap, the allowance limit and the balance limit. The allowance
	// and balance limits are the repay whose need (repay + fee + the largest tip) fits the stock at the floor price, the reference price less the
	// band ceiling; the allowance limit uses the smaller of the allowance and the stock supplied.
	stockLimit := amount
	if p.AllowanceUnits != nil {
		if allowance := scaled(p.AllowanceUnits, guarded.Decimals); allowance.Cmp(stockLimit) < 0 {
			stockLimit = allowance
		}
	}
	floorPrice := new(big.Rat).Mul(price, bandKeep)
	needPerRepay := new(big.Rat).Add(big.NewRat(1, 1), big.NewRat(p.FeeBps+p.TipMaxBps, 10_000))
	repayFor := func(stock *big.Rat) *big.Rat {
		return new(big.Rat).Quo(new(big.Rat).Mul(stock, floorPrice), needPerRepay)
	}
	allowanceLimit, balanceLimit := repayFor(stockLimit), repayFor(amount)
	var sliceCap *big.Rat
	if p.SliceCapUSDC != nil {
		sliceCap = new(big.Rat).Mul(scaled(p.SliceCapUSDC, debt.Decimals), usd(debt.PriceE8))
	}
	capped := false
	limit := func(bound *big.Rat) {
		if repay.Cmp(bound) > 0 {
			repay.Set(bound)
			capped = true
		}
	}
	limit(debtUSD)
	if sliceCap != nil {
		limit(sliceCap)
	}
	limit(allowanceLimit)
	limit(balanceLimit)

	// The dust rule: rather than leave less than the minimum repay, repay the whole debt, but only when the whole debt fits all three limits. The contract
	// compares in USDC units (liveDebt - repay < min(MIN_REPAY, liveDebt)), so this does too: dollars differ from units whenever USDC is not $1.00.
	unitsOf := func(usdValue *big.Rat) *big.Rat {
		u := new(big.Rat).Quo(usdValue, usd(debt.PriceE8))
		return u.Mul(u, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(debt.Decimals)), nil)))
	}
	debtUnits := new(big.Rat).SetInt(debt.Units)
	minimumRepay := new(big.Rat) // in USDC units
	if p.MinRepayUSDC != nil {
		minimumRepay = new(big.Rat).SetInt(p.MinRepayUSDC)
		if debtUnits.Cmp(minimumRepay) < 0 {
			minimumRepay = debtUnits
		}
	}
	if new(big.Rat).Sub(debtUnits, unitsOf(repay)).Cmp(minimumRepay) < 0 &&
		(sliceCap == nil || debtUSD.Cmp(sliceCap) <= 0) && debtUSD.Cmp(allowanceLimit) <= 0 && debtUSD.Cmp(balanceLimit) <= 0 {
		repay.Set(debtUSD)
	}
	// The guard refuses (RepayBelowMinimum) when a limit cuts the repay under the minimum and it is neither the repay to the target nor the whole debt.
	if repay.Sign() <= 0 || (p.MinRepayUSDC != nil && unitsOf(repay).Cmp(minimumRepay) < 0 && repay.Cmp(toTarget) != 0 && repay.Cmp(debtUSD) != 0) {
		if p.AllowanceUnits != nil && p.MinRepayUSDC != nil {
			// The smallest sale: the minimum repay in dollars, with the fee and the largest tip, at the floor price.
			minUSD := new(big.Rat).Mul(minimumRepay, usd(debt.PriceE8))
			minUSD.Quo(minUSD, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(debt.Decimals)), nil)))
			minSlice := new(big.Rat).Quo(new(big.Rat).Mul(minUSD, needPerRepay), floorPrice)
			if stockLimit.Cmp(minSlice) < 0 {
				return Estimate{Reason: "the guard cannot act at this guard limit: it is below the smallest sale", MinSlice: minSlice}
			}
		}
		if repay.Sign() <= 0 {
			return Estimate{Reason: "the target is not above the trigger"}
		}
		return Estimate{Reason: "the guard cannot act: its limits cut the repay under the smallest it may make"}
	}
	tip := tipFor(repay)

	// The stock the sale takes: repay, fee and tip in USDC, at the price at the trigger less the pool fee.
	needed := new(big.Rat).Add(new(big.Rat).Mul(repay, new(big.Rat).Add(big.NewRat(1, 1), big.NewRat(p.FeeBps, 10_000))), tip)
	sold := needed.Quo(needed, new(big.Rat).Mul(price, poolKeep))
	if repay.Cmp(debtUSD) == 0 {
		// The whole debt is repaid: no debt is left, so there is no health factor after.
		return Estimate{PriceAtTrigger: price, RepayUSD: repay, StockSold: sold, Capped: capped, WholeLoan: true}
	}
	// Collateral after: the weighted value at the trigger less the weighted value of the stock sold; debt after the repay.
	collateralAfter := new(big.Rat).Sub(atTrigger, new(big.Rat).Mul(new(big.Rat).Mul(sold, price), cf))
	debtAfter := new(big.Rat).Sub(debtUSD, repay)
	after := collateralAfter.Quo(collateralAfter, debtAfter)
	return Estimate{PriceAtTrigger: price, RepayUSD: repay, StockSold: sold, HealthFactorAfter: after, Capped: capped}
}
