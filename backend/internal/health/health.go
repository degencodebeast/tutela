// Package health computes what the health page shows for one loan: each stock's liquidation price and the
// margin line. Inputs are Aave reads; all math is exact (big.Rat), and nothing here touches the chain.
package health

import "math/big"

// Collateral is one collateral reserve of the loan. Stock is false for USDC collateral, which is held fixed.
type Collateral struct {
	Symbol    string
	Stock     bool
	Amount    *big.Int // token units
	Decimals  uint8
	PriceE8   *big.Int // USD price with 8 decimals
	FactorBps uint16   // collateral factor in basis points, from the user's own config key
}

// Debt is the loan's USDC debt.
type Debt struct {
	Units    *big.Int
	Decimals uint8
	PriceE8  *big.Int
}

// StockLine is one stock's row. LiquidationPrice and Drop are nil when one stock at zero still leaves the
// health factor above 1 ("no single-stock liquidation price"). Drop is a fraction of the current price; it is
// 0 or negative when the price is already at or past the liquidation price.
type StockLine struct {
	Symbol           string
	Amount           *big.Rat // in whole tokens
	PriceUSD         *big.Rat
	ValueUSD         *big.Rat
	LiquidationPrice *big.Rat
	Drop             *big.Rat
}

// Result is the computed view. Margin is a fraction in [0, 1].
type Result struct {
	Stocks        []StockLine
	CollateralUSD *big.Rat
	DebtUSD       *big.Rat
	Margin        *big.Rat
}

func scaled(units *big.Int, decimals uint8) *big.Rat {
	return new(big.Rat).SetFrac(units, new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil))
}

func usd(priceE8 *big.Int) *big.Rat { return new(big.Rat).SetFrac(priceE8, big.NewInt(1e8)) }

func factor(bps uint16) *big.Rat { return big.NewRat(int64(bps), 10_000) }

// Compute applies the spec's rules (4.7): liquidation price per stock with the other collateral held fixed,
// and the margin line over stock collateral with USDC collateral held fixed.
func Compute(collateral []Collateral, debt Debt) Result {
	debtUSD := new(big.Rat).Mul(scaled(debt.Units, debt.Decimals), usd(debt.PriceE8))
	res := Result{CollateralUSD: new(big.Rat), DebtUSD: debtUSD}

	totalWeighted, stockWeighted, fixedWeighted := new(big.Rat), new(big.Rat), new(big.Rat)
	weighted := make([]*big.Rat, len(collateral)) // factor x value, per entry
	for i, c := range collateral {
		amount := scaled(c.Amount, c.Decimals)
		value := new(big.Rat).Mul(amount, usd(c.PriceE8))
		res.CollateralUSD.Add(res.CollateralUSD, value)
		weighted[i] = new(big.Rat).Mul(value, factor(c.FactorBps))
		totalWeighted.Add(totalWeighted, weighted[i])
		if c.Stock {
			stockWeighted.Add(stockWeighted, weighted[i])
		} else {
			fixedWeighted.Add(fixedWeighted, weighted[i])
		}
	}

	for i, c := range collateral {
		if !c.Stock {
			continue
		}
		amount := scaled(c.Amount, c.Decimals)
		price := usd(c.PriceE8)
		line := StockLine{Symbol: c.Symbol, Amount: amount, PriceUSD: price, ValueUSD: new(big.Rat).Mul(amount, price)}
		others := new(big.Rat).Sub(totalWeighted, weighted[i])
		if others.Cmp(debtUSD) <= 0 && weighted[i].Sign() > 0 {
			// factor x amount x p + others = debt, so p = price x (debt - others) / (factor x value).
			need := new(big.Rat).Sub(debtUSD, others)
			ratio := new(big.Rat).Quo(need, weighted[i])
			line.LiquidationPrice = new(big.Rat).Mul(price, ratio)
			line.Drop = new(big.Rat).Sub(big.NewRat(1, 1), ratio)
		}
		res.Stocks = append(res.Stocks, line)
	}

	res.Margin = margin(stockWeighted, fixedWeighted, debtUSD)
	return res
}

// margin: stock collateral falls by x, USDC stays; debt = stockWeighted (1 - x) + fixedWeighted.
func margin(stockWeighted, fixedWeighted, debtUSD *big.Rat) *big.Rat {
	if stockWeighted.Sign() == 0 {
		return new(big.Rat)
	}
	x := new(big.Rat).Sub(debtUSD, fixedWeighted)
	x.Quo(x, stockWeighted)
	x.Sub(big.NewRat(1, 1), x)
	if x.Sign() < 0 {
		return new(big.Rat)
	}
	if x.Cmp(big.NewRat(1, 1)) > 0 {
		return big.NewRat(1, 1)
	}
	return x
}

// HealthFactor is the weighted collateral over the debt, both in USD: sum of factor x value, divided by the
// debt value. It is nil when there is no debt. FORK_FACTS (Aave) shows this equals the spoke's own figure.
func HealthFactor(collateral []Collateral, debt Debt) *big.Rat {
	debtUSD := new(big.Rat).Mul(scaled(debt.Units, debt.Decimals), usd(debt.PriceE8))
	if debtUSD.Sign() == 0 {
		return nil
	}
	weighted := new(big.Rat)
	for _, c := range collateral {
		value := new(big.Rat).Mul(scaled(c.Amount, c.Decimals), usd(c.PriceE8))
		weighted.Add(weighted, value.Mul(value, factor(c.FactorBps)))
	}
	return weighted.Quo(weighted, debtUSD)
}

// Withdraw returns a copy of the collateral with amount units of the named symbol taken out (not below 0).
func Withdraw(collateral []Collateral, symbol string, amount *big.Int) []Collateral {
	out := make([]Collateral, len(collateral))
	for i, c := range collateral {
		if c.Symbol == symbol {
			left := new(big.Int).Sub(c.Amount, amount)
			if left.Sign() < 0 {
				left.SetInt64(0)
			}
			c.Amount = left
		}
		out[i] = c
	}
	return out
}

// Repay returns the debt with amount units paid off (not below 0).
func Repay(debt Debt, amount *big.Int) Debt {
	left := new(big.Int).Sub(debt.Units, amount)
	if left.Sign() < 0 {
		left.SetInt64(0)
	}
	debt.Units = left
	return debt
}

// Borrow returns the debt with amount units added.
func Borrow(debt Debt, amount *big.Int) Debt {
	debt.Units = new(big.Int).Add(debt.Units, amount)
	return debt
}

// Supply returns a copy of the collateral with add.Amount units added to the reserve of the same symbol. A reserve
// the loan does not hold yet is appended as add is given (its price and collateral factor).
func Supply(collateral []Collateral, add Collateral) []Collateral {
	out := make([]Collateral, 0, len(collateral)+1)
	found := false
	for _, c := range collateral {
		if c.Symbol == add.Symbol {
			c.Amount = new(big.Int).Add(c.Amount, add.Amount)
			found = true
		}
		out = append(out, c)
	}
	if !found {
		out = append(out, add)
	}
	return out
}

// MaxBorrow is the most USDC units that can be borrowed on top of the debt and still leave the health factor at or above minHF: the
// largest b where HealthFactor(collateral, Borrow(debt, b)) >= minHF. It is cut down, never up, and 0 when nothing can be borrowed
// (no collateral, a zero price, or a debt already over the limit). It uses the same weighted sum as HealthFactor.
func MaxBorrow(collateral []Collateral, debt Debt, minHF *big.Rat) *big.Int {
	price := usd(debt.PriceE8)
	if price.Sign() <= 0 || minHF.Sign() <= 0 {
		return new(big.Int)
	}
	weighted := new(big.Rat)
	for _, c := range collateral {
		value := new(big.Rat).Mul(scaled(c.Amount, c.Decimals), usd(c.PriceE8))
		weighted.Add(weighted, value.Mul(value, factor(c.FactorBps)))
	}
	// The debt value may be at most weighted / minHF, so the debt units may be at most that over the price, scaled by the decimals.
	limitUnits := new(big.Rat).Quo(weighted, minHF)
	limitUnits.Quo(limitUnits, price)
	limitUnits.Mul(limitUnits, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(debt.Decimals)), nil)))
	max := new(big.Int).Quo(limitUnits.Num(), limitUnits.Denom())
	max.Sub(max, debt.Units)
	if max.Sign() < 0 {
		return new(big.Int)
	}
	return max
}

// OnlyStockCollateral is true when exactly one collateral of the loan has a non-zero value (an amount and a price) and it is a stock. USDC collateral with a
// value, or a second stock with a value, make it false.
func OnlyStockCollateral(collateral []Collateral) bool {
	valued, isStock := 0, false
	for _, c := range collateral {
		if c.Amount != nil && c.Amount.Sign() > 0 && c.PriceE8 != nil && c.PriceE8.Sign() > 0 {
			valued++
			isStock = c.Stock
		}
	}
	return valued == 1 && isStock
}
