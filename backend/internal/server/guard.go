package server

import (
	"context"
	"fmt"
	"log"
	"math/big"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
)

// GuardReader reads the guard's state for one loan, and the health factor after one withdraw or repay.
type GuardReader interface {
	ReadPageGuard(ctx context.Context, borrower common.Address) (loan.GuardView, error)
	ReadAfter(ctx context.Context, borrower common.Address, action string, reserveID int, amount *big.Int) (loan.AfterView, error)
	// ReadBorrowAfter is the health factor after an optional deposit and a USDC borrow.
	ReadBorrowAfter(ctx context.Context, borrower common.Address, amount *big.Int, deposit *loan.Deposit) (loan.AfterView, error)
	// ReadBorrowRate is Aave's variable yearly rate on USDC debt, in RAY.
	ReadBorrowRate(ctx context.Context) (*big.Int, error)
	// ReadStockReserves lists the stocks the borrow screen may take as a deposit.
	ReadStockReserves(ctx context.Context) ([]loan.StockReserve, error)
}

// GuardChecker is the small read an open loan tab makes every 5 s between full guard reads (loan.Reader.ReadGuardCheck): one node request.
type GuardChecker interface {
	ReadGuardCheck(ctx context.Context, borrower common.Address) (loan.GuardCheck, error)
}

// guardCheckResponse is the loan's position at one block. The page makes a full guard read when it moved.
type guardCheckResponse struct {
	Block           uint64  `json:"block"`
	HasLoan         bool    `json:"hasLoan"`
	HealthFactorWad *string `json:"healthFactorWad"`
	DebtUnits       string  `json:"debtUnits"`
}

// pageLimitWad is the safe page limit for borrow and withdraw (spec 4.7): a page rule, not a contract rule.
var pageLimitWad = new(big.Int).Mul(big.NewInt(14), new(big.Int).Exp(big.NewInt(10), big.NewInt(17), nil))

type guardResponse struct {
	// Block is the one block that every figure of this answer was read at.
	Block           uint64        `json:"block"`
	Address         string        `json:"address"`
	Mode            config.Mode   `json:"mode"`
	Label           string        `json:"label,omitempty"`
	HasLoan         bool          `json:"hasLoan"`
	HealthFactor    *string       `json:"healthFactor"`
	HealthFactorWad *string       `json:"healthFactorWad"`
	Guard           string        `json:"guard"`
	Spoke           string        `json:"spoke"`
	Giver           string        `json:"giver"`
	Taker           string        `json:"taker"`
	UsdcToken       string        `json:"usdcToken"`
	ChainID         uint64        `json:"chainId"`
	Limits          limitsJSON    `json:"limits"`
	Rule            ruleJSON      `json:"rule"`
	Approvals       approvalsJSON `json:"approvals"`
	AllowanceLeft   string        `json:"allowanceLeft"`
	Supplied        string        `json:"supplied"`
	MinSlice        string        `json:"minSlice"`
	DebtUnits       string        `json:"debtUnits"`
	Holdings        []holdingJSON `json:"holdings"`
	// StockIsOnlyCollateral: the loan's whole collateral is one stock (the web says what a fall in it means only then).
	StockIsOnlyCollateral bool       `json:"stockIsOnlyCollateral"`
	Status                statusJSON `json:"status"`
	StuckReason           string     `json:"stuckReason,omitempty"`
	// CannotAct is "allowance", "stock", "cap" or "waits" when a refusal says why protect cannot run, and "stockOff" or
	// "stockCapped" with any status when the guarded stock is turned off or capped under the smallest repay; absent otherwise.
	CannotAct string `json:"cannotAct,omitempty"`
	// Wait is present while the guard waits for the cooldown or the window: a normal wait, not a fault.
	Wait *waitJSON `json:"wait,omitempty"`
	// ProtectPreview is what protect would repay (USDC units) and sell (stock units) now; absent when it would not run.
	ProtectPreview *protectPreviewJSON `json:"protectPreview,omitempty"`
}

// waitJSON: Kind is "cooldown" or "window"; EndsAt is the Unix time the guard can act again. For a window wait,
// BudgetLeft is the repay the window still allows and MinRepay the smallest repay the guard makes (USDC units).
type waitJSON struct {
	Kind       loan.WaitKind `json:"kind"`
	EndsAt     uint64        `json:"endsAt"`
	BudgetLeft string        `json:"budgetLeft,omitempty"`
	MinRepay   string        `json:"minRepay,omitempty"`
}

// protectPreviewJSON: RestToWallet is true when the guarded stock's reserve is frozen, so the unsold rest of the slice
// goes to the borrower's wallet, not back into the loan.
type protectPreviewJSON struct {
	Repay        string `json:"repay"`
	Slice        string `json:"slice"`
	RestToWallet bool   `json:"restToWallet"`
}

// limitsJSON carries the contract's own bounds, as the contract stores them: health factors with 18 decimals.
type limitsJSON struct {
	MinTriggerWad   string `json:"minTriggerWad"`
	MaxTriggerWad   string `json:"maxTriggerWad"`
	MinTargetGapWad string `json:"minTargetGapWad"`
	MaxTargetWad    string `json:"maxTargetWad"`
}

type ruleJSON struct {
	Active      bool   `json:"active"`
	Trigger     string `json:"trigger"`
	Target      string `json:"target"`
	TriggerWad  string `json:"triggerWad"`
	TargetWad   string `json:"targetWad"`
	StockID     int    `json:"stockReserveId"`
	StockSymbol string `json:"stockSymbol"`
}

type approvalsJSON struct {
	Giver bool `json:"giver"`
	Taker bool `json:"taker"`
}

type holdingJSON struct {
	ReserveID  int    `json:"reserveId"`
	Symbol     string `json:"symbol"`
	Decimals   int    `json:"decimals"`
	Supplied   string `json:"supplied"`
	Underlying string `json:"underlying"`
}

type statusJSON struct {
	Kind  loan.StatusKind `json:"kind"`
	Stock string          `json:"stock,omitempty"`
}

type afterResponse struct {
	HasLoan bool    `json:"hasLoan"`
	Now     string  `json:"now"`
	After   *string `json:"after"`
	// Allowed is false when the health factor after is under the 1.4 page limit.
	Allowed bool `json:"allowed"`
	// MaxBorrow is, for a borrow question, the most USDC units to borrow that keep the health factor at the Safe max level (loan.SafeMaxHF).
	MaxBorrow *string `json:"maxBorrow,omitempty"`
	// StockIsOnlyCollateral: the loan's whole collateral is one stock.
	StockIsOnlyCollateral bool `json:"stockIsOnlyCollateral"`
}

func registerGuardRoutes(mux *http.ServeMux, cfg config.Config, reader GuardReader) {
	mux.HandleFunc("GET /api/guard/{address}", func(w http.ResponseWriter, r *http.Request) {
		if !cfg.GuardDeployed() {
			writeNotDeployed(w)
			return
		}
		borrower, ok := addressParam(w, r)
		if !ok {
			return
		}
		started := time.Now()
		view, err := reader.ReadPageGuard(r.Context(), borrower)
		if err != nil {
			log.Printf("guard read failed for %s after %s: %v", borrower.Hex(), time.Since(started).Round(time.Millisecond), err)
			chainReadFailed(w, r)
			return
		}
		writeJSON(w, http.StatusOK, toGuardResponse(cfg, borrower, view))
	})
	if checker, ok := reader.(GuardChecker); ok {
		mux.HandleFunc("GET /api/guard/{address}/check", func(w http.ResponseWriter, r *http.Request) {
			if !cfg.GuardDeployed() {
				writeNotDeployed(w)
				return
			}
			borrower, ok := addressParam(w, r)
			if !ok {
				return
			}
			c, err := checker.ReadGuardCheck(r.Context(), borrower)
			if err != nil {
				log.Printf("guard check failed for %s: %v", borrower.Hex(), err)
				chainReadFailed(w, r)
				return
			}
			resp := guardCheckResponse{Block: c.Block, HasLoan: c.HasLoan, DebtUnits: orZero(c.DebtUnits).String()}
			if c.HealthFactor != nil {
				wad := c.HealthFactor.String()
				resp.HealthFactorWad = &wad
			}
			writeJSON(w, http.StatusOK, resp)
		})
	}
	mux.HandleFunc("GET /api/after/{address}", func(w http.ResponseWriter, r *http.Request) {
		if !cfg.GuardDeployed() {
			writeNotDeployed(w)
			return
		}
		borrower, ok := addressParam(w, r)
		if !ok {
			return
		}
		started := time.Now()
		q := r.URL.Query()
		action := q.Get("action")
		var view loan.AfterView
		var err error
		if action == loan.ActionBorrow {
			amount, deposit, ok := parseBorrow(q)
			if !ok {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad borrow or deposit"})
				return
			}
			view, err = reader.ReadBorrowAfter(r.Context(), borrower, amount, deposit)
		} else {
			reserve, errReserve := strconv.Atoi(q.Get("reserve"))
			amount, okAmount := new(big.Int).SetString(q.Get("amount"), 10)
			if (action != loan.ActionWithdraw && action != loan.ActionRepay) || errReserve != nil || reserve < 0 || !okAmount || amount.Sign() < 0 ||
				q.Has("depositReserve") || q.Has("depositAmount") {
				writeJSON(w, http.StatusBadRequest, map[string]string{"error": "bad action, reserve or amount"})
				return
			}
			view, err = reader.ReadAfter(r.Context(), borrower, action, reserve, amount)
		}
		if err != nil {
			log.Printf("after read failed for %s after %s: %v", borrower.Hex(), time.Since(started).Round(time.Millisecond), err)
			chainReadFailed(w, r)
			return
		}
		writeJSON(w, http.StatusOK, toAfterResponse(action, view))
	})
	mux.HandleFunc("GET /api/borrow/{address}", func(w http.ResponseWriter, r *http.Request) {
		if _, ok := addressParam(w, r); !ok {
			return
		}
		rate, err := reader.ReadBorrowRate(r.Context())
		if err != nil || rate == nil {
			log.Printf("borrow rate read failed: %v", err)
			chainReadFailed(w, r)
			return
		}
		reserves, err := reader.ReadStockReserves(r.Context())
		if err != nil {
			log.Printf("stock reserves read failed: %v", err)
			chainReadFailed(w, r)
			return
		}
		resp := borrowInfoResponse{DrawnRateRay: rate.String(), AprPercent: aprPercent(rate), Stocks: []stockReserveJSON{}}
		for _, s := range reserves {
			resp.Stocks = append(resp.Stocks, stockReserveJSON{ReserveID: s.ReserveID, Symbol: s.Symbol, Decimals: int(s.Decimals), Underlying: s.Underlying.Hex()})
		}
		writeJSON(w, http.StatusOK, resp)
	})
}

// borrowInfoResponse is what the borrow screen reads once: Aave's USDC borrow rate and the stocks it may deposit.
type borrowInfoResponse struct {
	DrawnRateRay string             `json:"drawnRateRay"`
	AprPercent   string             `json:"aprPercent"`
	Stocks       []stockReserveJSON `json:"stocks"`
}

type stockReserveJSON struct {
	ReserveID  int    `json:"reserveId"`
	Symbol     string `json:"symbol"`
	Decimals   int    `json:"decimals"`
	Underlying string `json:"underlying"`
}

// aprPercent shows a yearly rate in RAY (1e27) as a percent with two decimals, rounded down.
func aprPercent(ray *big.Int) string {
	hundredths := new(big.Int).Div(ray, new(big.Int).Exp(big.NewInt(10), big.NewInt(23), nil))
	whole, frac := new(big.Int).DivMod(hundredths, big.NewInt(100), new(big.Int))
	return whole.String() + "." + fmt.Sprintf("%02d", frac.Int64())
}

// maxAmount is the largest amount the page may ask about: Aave keeps balances in 120-bit shares.
var maxAmount = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 120), big.NewInt(1))

func positiveAmount(raw string) (*big.Int, bool) {
	v, ok := new(big.Int).SetString(raw, 10)
	if !ok || v.Sign() <= 0 || v.Cmp(maxAmount) > 0 {
		return nil, false
	}
	return v, true
}

// parseBorrow reads a borrow question: reserve 7 (USDC), a positive bounded amount, and either both deposit
// values (a configured stock reserve and a positive bounded amount) or neither.
func parseBorrow(q url.Values) (*big.Int, *loan.Deposit, bool) {
	if q.Get("reserve") != strconv.Itoa(loan.USDCReserve) {
		return nil, nil, false
	}
	amount, ok := positiveAmount(q.Get("amount"))
	if !ok {
		return nil, nil, false
	}
	if !q.Has("depositReserve") && !q.Has("depositAmount") {
		return amount, nil, true
	}
	id, err := strconv.Atoi(q.Get("depositReserve"))
	if err != nil || !loan.IsStockReserve(id) {
		return nil, nil, false
	}
	dep, ok := positiveAmount(q.Get("depositAmount"))
	if !ok {
		return nil, nil, false
	}
	return amount, &loan.Deposit{ReserveID: id, Amount: dep}, true
}

func addressParam(w http.ResponseWriter, r *http.Request) (common.Address, bool) {
	raw := r.PathValue("address")
	if !common.IsHexAddress(raw) {
		writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not an address"})
		return common.Address{}, false
	}
	return common.HexToAddress(raw), true
}

func toAfterResponse(action string, v loan.AfterView) afterResponse {
	resp := afterResponse{HasLoan: v.HasLoan, Allowed: true, StockIsOnlyCollateral: v.StockIsOnlyCollateral}
	if action == loan.ActionBorrow && v.SafeMax != nil {
		max := v.SafeMax.String()
		resp.MaxBorrow = &max
	}
	if !v.HasLoan && v.After == nil {
		return resp
	}
	if v.Now != nil {
		resp.Now = loan.FormatHealthFactor(v.Now)
	}
	if v.After == nil {
		return resp
	}
	after := loan.FormatHealthFactor(v.After)
	resp.After = &after
	// Borrow and withdraw have the page limit; a repay raises the health factor.
	if (action == loan.ActionWithdraw || action == loan.ActionBorrow) && v.After.Cmp(pageLimitWad) < 0 {
		resp.Allowed = false
	}
	return resp
}

func toGuardResponse(cfg config.Config, borrower common.Address, v loan.GuardView) guardResponse {
	resp := guardResponse{
		Block: v.Block, Address: borrower.Hex(), Mode: cfg.Mode, HasLoan: v.HasLoan,
		Guard: cfg.Guard.Hex(), Spoke: cfg.Spoke.Hex(), Giver: v.Giver.Hex(), Taker: v.Taker.Hex(), UsdcToken: v.UsdcToken.Hex(), ChainID: cfg.ChainID,
		Approvals:     approvalsJSON{Giver: v.GiverApproved, Taker: v.TakerApproved},
		AllowanceLeft: v.AllowanceLeft.String(), Supplied: v.Supplied.String(), MinSlice: v.MinSlice.String(),
		DebtUnits: orZero(v.DebtUnits).String(), Holdings: []holdingJSON{}, StockIsOnlyCollateral: v.StockIsOnlyCollateral,
		Status: statusJSON{Kind: v.Status.Kind, Stock: v.Status.Stock}, StuckReason: v.StuckReason, CannotAct: v.CannotAct,
	}
	if v.Wait != nil {
		resp.Wait = &waitJSON{Kind: v.Wait.Kind, EndsAt: v.Wait.EndsAt}
		if v.Wait.Kind == loan.WaitWindow {
			resp.Wait.BudgetLeft, resp.Wait.MinRepay = orZero(v.Wait.BudgetLeft).String(), orZero(v.Limits.MinRepay).String()
		}
	}
	if v.ProtectPreview != nil {
		resp.ProtectPreview = &protectPreviewJSON{Repay: v.ProtectPreview.Repay.String(), Slice: v.ProtectPreview.Slice.String(), RestToWallet: v.ProtectPreview.RestToWallet}
	}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	if v.HealthFactor != nil {
		hf := loan.FormatHealthFactor(v.HealthFactor)
		wad := v.HealthFactor.String()
		resp.HealthFactor, resp.HealthFactorWad = &hf, &wad
	}
	resp.Limits = limitsJSON{
		MinTriggerWad: orZero(v.Limits.MinTrigger).String(), MaxTriggerWad: orZero(v.Limits.MaxTrigger).String(),
		MinTargetGapWad: orZero(v.Limits.MinTargetGap).String(), MaxTargetWad: orZero(v.Limits.MaxTarget).String(),
	}
	resp.Rule = ruleJSON{
		Active: v.Rule.Active, Trigger: exactWad(v.Rule.Trigger), Target: exactWad(v.Rule.Target),
		TriggerWad: orZero(v.Rule.Trigger).String(), TargetWad: orZero(v.Rule.Target).String(),
		StockID: v.Rule.GuardedStock, StockSymbol: loan.ReserveSymbol(v.Rule.GuardedStock),
	}
	for _, h := range v.Holdings {
		resp.Holdings = append(resp.Holdings, holdingJSON{ReserveID: h.ReserveID, Symbol: h.Symbol, Decimals: int(h.Decimals), Supplied: h.Supplied.String(), Underlying: h.Underlying.Hex()})
	}
	return resp
}

func orZero(v *big.Int) *big.Int {
	if v == nil {
		return new(big.Int)
	}
	return v
}

// exactWad shows a WAD value with every decimal it has and at least two, never rounded: a trigger shown
// lower than the real one would misstate when the guard acts.
func exactWad(v *big.Int) string {
	whole, frac := new(big.Int).DivMod(orZero(v), scale(18), new(big.Int))
	digits := strings.TrimRight(fixed(frac, 18)[2:], "0")
	for len(digits) < 2 {
		digits += "0"
	}
	return whole.String() + "." + digits
}
