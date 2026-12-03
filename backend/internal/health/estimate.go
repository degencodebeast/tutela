package health

import "math/big"

// ProtectParams are the guard's own numbers that shape one protect, read live from the contract and the pool.
type ProtectParams struct {
	FeeBps    int64
	TipMaxBps int64
	// PoolFeePpm is the stock pool's fee. The estimate sells at the price at the trigger less this fee (a quote with no
	// price impact: the slice is small next to the pool).
	PoolFeePpm int64
	// SliceCapUSDC is the stock's slice cap in USDC units; nil means no cap.
	SliceCapUSDC *big.Int
}

// Estimate is what one protect would do at the trigger. It is an estimate: the real protect reads live prices.
type Estimate struct {
	// Reason says why there is no estimate; empty when the figures are set.
	Reason string
	// PriceAtTrigger is the guarded stock's USD price at which the loan reaches the trigger, other collateral fixed.
	PriceAtTrigger *big.Rat
	RepayUSD       *big.Rat
	// StockSold is the stock (whole tokens) the sale takes at that price, with the fee, the largest tip and the pool fee.
	StockSold *big.Rat
	// HealthFactorAfter is where the loan lands. It is the target unless a limit cut the repay.
	HealthFactorAfter *big.Rat
	Capped            bool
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

	// k: USD of stock at the price at the trigger that one USD of repay takes: (1 + fee + tip) / (1 - pool fee).
	need := new(big.Rat).Add(big.NewRat(1, 1), big.NewRat(p.FeeBps+p.TipMaxBps, 10_000))
	k := need.Quo(need, new(big.Rat).Sub(big.NewRat(1, 1), big.NewRat(p.PoolFeePpm, 1_000_000)))
	denominator := new(big.Rat).Sub(target, new(big.Rat).Mul(cf, k))
	if denominator.Sign() <= 0 {
		return Estimate{Reason: "this target cannot be reached by selling this stock"}
	}
	repay := new(big.Rat).Mul(debtUSD, new(big.Rat).Quo(new(big.Rat).Sub(target, trigger), denominator))
	capped := false
	limit := func(bound *big.Rat) {
		if repay.Cmp(bound) > 0 {
			repay.Set(bound)
			capped = true
		}
	}
	limit(debtUSD)
	if p.SliceCapUSDC != nil {
		limit(new(big.Rat).Mul(scaled(p.SliceCapUSDC, debt.Decimals), usd(debt.PriceE8)))
	}
	// The slice cannot be more than the stock supplied: its value at the price at the trigger is k x repay.
	limit(new(big.Rat).Quo(new(big.Rat).Mul(amount, price), k))
	if repay.Sign() <= 0 {
		return Estimate{Reason: "the target is not above the trigger"}
	}

	sold := new(big.Rat).Quo(new(big.Rat).Mul(repay, k), price)
	// Collateral after: the weighted value at the trigger less the weighted value of the stock sold; debt after the repay.
	collateralAfter := new(big.Rat).Sub(atTrigger, new(big.Rat).Mul(new(big.Rat).Mul(sold, price), cf))
	debtAfter := new(big.Rat).Sub(debtUSD, repay)
	after := target
	if capped {
		if debtAfter.Sign() == 0 {
			return Estimate{PriceAtTrigger: price, RepayUSD: repay, StockSold: sold, Capped: true, Reason: "the repay would clear the whole debt"}
		}
		after = collateralAfter.Quo(collateralAfter, debtAfter)
	}
	return Estimate{PriceAtTrigger: price, RepayUSD: repay, StockSold: sold, HealthFactorAfter: new(big.Rat).Set(after), Capped: capped}
}
