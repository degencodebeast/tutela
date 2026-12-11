package server

import (
	"context"
	"log"
	"math/big"
	"net/http"
	"strconv"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
)

// EstimateReader plays one protect at a trigger for a loan that has no rule yet. A reader that does not implement it
// leaves the route out.
type EstimateReader interface {
	ReadEstimate(ctx context.Context, borrower common.Address, reserveID int, trigger, target, allowance *big.Int) (loan.EstimateView, error)
}

// estimateResponse is the setup estimate. Every number is an estimate and the page says so.
type estimateResponse struct {
	Mode        config.Mode `json:"mode"`
	Label       string      `json:"label,omitempty"`
	StockSymbol string      `json:"stockSymbol"`
	// Reason says why there is no estimate; the figures are absent then.
	Reason            string `json:"reason,omitempty"`
	PriceAtTrigger    string `json:"priceAtTrigger,omitempty"`
	RepayUsdc         string `json:"repayUsdc,omitempty"`
	StockSold         string `json:"stockSold,omitempty"`
	HealthFactorAfter string `json:"healthFactorAfter,omitempty"`
	Capped            bool   `json:"capped"`
	// WholeLoan is true when the protect repays the whole loan; there is no health factor after then.
	WholeLoan bool `json:"wholeLoan,omitempty"`
}

func registerEstimateRoute(mux *http.ServeMux, cfg config.Config, reader EstimateReader) {
	mux.HandleFunc("GET /api/estimate/{address}", func(w http.ResponseWriter, r *http.Request) {
		if !cfg.GuardDeployed() {
			writeNotDeployed(w)
			return
		}
		borrower, ok := addressParam(w, r)
		if !ok {
			return
		}
		q := r.URL.Query()
		reserve, errReserve := strconv.Atoi(q.Get("reserve"))
		trigger, okTrigger := new(big.Int).SetString(q.Get("trigger"), 10)
		target, okTarget := new(big.Int).SetString(q.Get("target"), 10)
		if errReserve != nil || !loan.IsStockReserve(reserve) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not a stock reserve"})
			return
		}
		// The allowance is optional: the typed allowance in token units of the stock. Present but not a number is a bad request.
		var allowance *big.Int
		if q.Has("allowance") {
			var okAllowance bool
			if allowance, okAllowance = new(big.Int).SetString(q.Get("allowance"), 10); !okAllowance || allowance.Sign() <= 0 {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad allowance"})
				return
			}
		}
		if errReserve != nil || reserve < 0 || !okTrigger || !okTarget || trigger.Sign() <= 0 || target.Cmp(trigger) <= 0 {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad reserve, trigger or target"})
			return
		}
		started := time.Now()
		view, err := reader.ReadEstimate(r.Context(), borrower, reserve, trigger, target, allowance)
		if err != nil {
			log.Printf("estimate read failed for %s after %s: %v", borrower.Hex(), time.Since(started).Round(time.Millisecond), err)
			writeJSON(w, http.StatusBadGateway, map[string]string{"error": "chain read failed"})
			return
		}
		writeJSON(w, http.StatusOK, toEstimateResponse(cfg, view))
	})
}

func toEstimateResponse(cfg config.Config, v loan.EstimateView) estimateResponse {
	resp := estimateResponse{Mode: cfg.Mode, StockSymbol: v.StockSymbol, Reason: v.Reason, Capped: v.Capped}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	if v.Reason != "" || v.RepayUSD == nil {
		return resp
	}
	resp.PriceAtTrigger = v.PriceAtTrigger.FloatString(2)
	resp.RepayUsdc = v.RepayUSD.FloatString(2)
	resp.StockSold = ceilString(v.StockSold, int(v.StockDecimals))
	resp.WholeLoan = v.WholeLoan
	if v.HealthFactorAfter != nil {
		resp.HealthFactorAfter = floorString(v.HealthFactorAfter, 2)
	}
	return resp
}

// ceilString writes a rational with `decimals` digits, rounded up: the stock the sale takes is never shown short.
func ceilString(r *big.Rat, decimals int) string {
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
	scaled := new(big.Rat).Mul(r, new(big.Rat).SetInt(scale))
	q, rem := new(big.Int).QuoRem(scaled.Num(), scaled.Denom(), new(big.Int))
	if rem.Sign() > 0 {
		q.Add(q, big.NewInt(1))
	}
	return new(big.Rat).SetFrac(q, scale).FloatString(decimals)
}

// floorString writes a rational with `decimals` digits, rounded down, as the page writes every health factor.
func floorString(r *big.Rat, decimals int) string {
	scale := new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
	scaled := new(big.Rat).Mul(r, new(big.Rat).SetInt(scale))
	q := new(big.Int).Quo(scaled.Num(), scaled.Denom())
	return new(big.Rat).SetFrac(q, scale).FloatString(decimals)
}
