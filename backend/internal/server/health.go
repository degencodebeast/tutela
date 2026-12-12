package server

import (
	"math/big"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

type healthResponse struct {
	Address         string      `json:"address"`
	Mode            config.Mode `json:"mode"`
	Label           string      `json:"label,omitempty"`
	HasLoan         bool        `json:"hasLoan"`
	HasCollateral   bool        `json:"hasCollateral"`
	HealthFactor    *string     `json:"healthFactor"`
	HealthFactorWad *string     `json:"healthFactorWad"`
	CollateralUsd   *string     `json:"collateralUsd"`
	DebtUsdc        *string     `json:"debtUsdc"`
	MarginPercent   *string     `json:"marginPercent"`
	Stocks          []stockJSON `json:"stocks"`
	// The guard's own trigger and target (WAD) when its rule is on; null without one.
	GuardTriggerWad *string `json:"guardTriggerWad"`
	GuardTargetWad  *string `json:"guardTargetWad"`
}

type stockJSON struct {
	Symbol              string  `json:"symbol"`
	Amount              string  `json:"amount"`
	PriceUsd            string  `json:"priceUsd"`
	ValueUsd            string  `json:"valueUsd"`
	LiquidationPriceUsd *string `json:"liquidationPriceUsd"`
	DropPercent         *string `json:"dropPercent"`
	// LiquidationReached: the price is already at or past the liquidation price (health factor 1 or less).
	LiquidationReached bool `json:"liquidationReached"`
	// NoSingleStockLiquidation: one stock at zero still leaves the health factor above 1.
	NoSingleStockLiquidation bool `json:"noSingleStockLiquidation"`
}

func toHealthResponse(cfg config.Config, borrower common.Address, v loan.HealthView) healthResponse {
	resp := healthResponse{Address: borrower.Hex(), Mode: cfg.Mode, HasLoan: v.HasLoan, HasCollateral: v.HasCollateral, Stocks: []stockJSON{}}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	if !v.HasLoan {
		return resp
	}
	hf, wad := loan.FormatHealthFactor(v.HealthFactor), v.HealthFactor.String()
	collateral, debt := v.Result.CollateralUSD.FloatString(2), v.Result.DebtUSD.FloatString(2)
	margin := percent(v.Result.Margin)
	resp.HealthFactor, resp.HealthFactorWad = &hf, &wad
	resp.CollateralUsd, resp.DebtUsdc, resp.MarginPercent = &collateral, &debt, &margin
	for _, s := range v.Result.Stocks {
		resp.Stocks = append(resp.Stocks, toStockJSON(s))
	}
	if v.Rule != nil {
		trigger, target := v.Rule.Trigger.String(), v.Rule.Target.String()
		resp.GuardTriggerWad, resp.GuardTargetWad = &trigger, &target
	}
	return resp
}

func toStockJSON(s health.StockLine) stockJSON {
	out := stockJSON{
		Symbol: s.Symbol, Amount: s.Amount.FloatString(8), PriceUsd: s.PriceUSD.FloatString(2), ValueUsd: s.ValueUSD.FloatString(2),
	}
	if s.LiquidationPrice == nil {
		out.NoSingleStockLiquidation = true
		return out
	}
	price, drop := ceilFixed(s.LiquidationPrice, 2), percent(s.Drop)
	out.LiquidationPriceUsd, out.DropPercent = &price, &drop
	out.LiquidationReached = s.Drop.Sign() <= 0
	return out
}

// percent shows a fraction as a percent with one decimal, rounded down, so a page never claims a bigger
// fall than the loan survives. Values at or under 0 show as 0.0.
func percent(fraction *big.Rat) string {
	if fraction.Sign() <= 0 {
		return "0.0"
	}
	return floorFixed(new(big.Rat).Mul(fraction, big.NewRat(100, 1)), 1)
}

func scale(places int) *big.Int {
	return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(places)), nil)
}

func fixed(n *big.Int, places int) string {
	return new(big.Rat).SetFrac(n, scale(places)).FloatString(places)
}

func floorFixed(r *big.Rat, places int) string {
	n := new(big.Int).Mul(r.Num(), scale(places))
	return fixed(n.Div(n, r.Denom()), places)
}

// ceilFixed rounds up: a liquidation price is shown no lower than it is.
func ceilFixed(r *big.Rat, places int) string {
	n := new(big.Int).Mul(r.Num(), scale(places))
	q, m := new(big.Int).DivMod(n, r.Denom(), new(big.Int))
	if m.Sign() != 0 {
		q.Add(q, big.NewInt(1))
	}
	return fixed(q, places)
}
