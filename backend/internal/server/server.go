// Package server is the HTTP API the page reads. It holds the RPC address; no response ever contains it.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/nodeguard"
)

// LoanReader reads one loan's view.
type LoanReader interface {
	Read(ctx context.Context, borrower common.Address) (loan.View, error)
	ReadHealth(ctx context.Context, borrower common.Address) (loan.HealthView, error)
	GuardReader
}

type loanResponse struct {
	Address       string        `json:"address"`
	Mode          config.Mode   `json:"mode"`
	Label         string        `json:"label,omitempty"`
	Guard         string        `json:"guard"`
	HasLoan       bool          `json:"hasLoan"`
	HasCollateral bool          `json:"hasCollateral"`
	HealthFactor  *string       `json:"healthFactor"`
	Receipts      []receiptJSON `json:"receipts"`
	// Liquidation is the latest liquidation call against the address (debt in USDC units, stock in the stock's own units), or null.
	Liquidation *liquidationJSON `json:"liquidation"`
	// History is "complete" when the server has read all past activity up to the chain head, or "reading" while it has not (or the
	// last read failed). While it is "reading", an empty receipts list or a null liquidation means "not known yet", never "none".
	History      string    `json:"history"`
	ProtectCheck checkJSON `json:"protectCheck"`
}

type liquidationJSON struct {
	TxHash           string `json:"txHash"`
	BlockNumber      uint64 `json:"blockNumber"`
	Liquidator       string `json:"liquidator"`
	StockSymbol      string `json:"stockSymbol"`
	StockDecimals    int    `json:"stockDecimals"`
	DebtRepaid       string `json:"debtRepaid"`
	CollateralSeized string `json:"collateralSeized"`
	// RestoredPremiumRay is the premium debt the call restored, in ray (1e27 per USDC unit). DebtRepaid does not include it.
	RestoredPremiumRay string `json:"restoredPremiumRay"`
}

type receiptJSON struct {
	TxHash      string `json:"txHash"`
	BlockNumber uint64 `json:"blockNumber"`
	Caller      string `json:"caller"`
	// HealthFactor is the health factor after the protect; HealthFactorBefore is the one before.
	HealthFactor       string `json:"healthFactor"`
	HealthFactorBefore string `json:"healthFactorBefore"`
	Borrower           string `json:"borrower"`
	StockReserveID     int    `json:"stockReserveId"`
	StockSymbol        string `json:"stockSymbol"`
	StockDecimals      int    `json:"stockDecimals"`
	// The amounts are the event's own units as decimal strings: USDC with 6 decimals, the stock with StockDecimals,
	// prices as USDC per whole stock with 18 decimals.
	Repay           string `json:"repay"`
	StockWithdrawn  string `json:"stockWithdrawn"`
	StockSold       string `json:"stockSold"`
	StockResupplied string `json:"stockResupplied"`
	UsdcReceived    string `json:"usdcReceived"`
	OraclePrice     string `json:"oraclePrice"`
	TwapPrice       string `json:"twapPrice"`
	FloorPrice      string `json:"floorPrice"`
	Fee             string `json:"fee"`
	Tip             string `json:"tip"`
}

type checkJSON struct {
	WouldSucceed bool   `json:"wouldSucceed"`
	RevertReason string `json:"revertReason,omitempty"`
}

// New returns the API handler.
func New(cfg config.Config, reader LoanReader, opts ...Option) http.Handler {
	o := options{readDeadline: ReadDeadlineFor(cfg.Mode)}
	for _, opt := range opts {
		opt(&o)
	}
	mux := http.NewServeMux()
	mux.HandleFunc("GET /api/loan/{address}", func(w http.ResponseWriter, r *http.Request) {
		if !cfg.GuardDeployed() {
			writeNotDeployed(w)
			return
		}
		raw := r.PathValue("address")
		if !common.IsHexAddress(raw) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not an address"})
			return
		}
		borrower := common.HexToAddress(raw)
		view, err := reader.Read(r.Context(), borrower)
		if errors.Is(err, loan.ErrGuardNotDeployed) {
			writeNotDeployed(w)
			return
		}
		if err != nil {
			log.Printf("loan read failed for %s: %v", borrower.Hex(), err)
			chainReadFailed(w, r)
			return
		}
		writeJSON(w, http.StatusOK, toResponse(cfg, borrower, view))
	})
	mux.HandleFunc("GET /api/health/{address}", func(w http.ResponseWriter, r *http.Request) {
		raw := r.PathValue("address")
		if !common.IsHexAddress(raw) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not an address"})
			return
		}
		borrower := common.HexToAddress(raw)
		view, err := reader.ReadHealth(r.Context(), borrower)
		if err != nil {
			log.Printf("health read failed for %s: %v", borrower.Hex(), err)
			chainReadFailed(w, r)
			return
		}
		writeJSON(w, http.StatusOK, toHealthResponse(cfg, borrower, view))
	})
	registerGapRoute(mux, o.gaps)
	registerGuardRoutes(mux, cfg, reader)
	if er, ok := reader.(EstimateReader); ok {
		registerEstimateRoute(mux, cfg, er)
	}
	if o.weekend != nil {
		registerWeekendRoute(mux, cfg, o.weekend)
	}
	return withReadDeadline(o.readDeadline, mux)
}

func toResponse(cfg config.Config, borrower common.Address, v loan.View) loanResponse {
	resp := loanResponse{
		Address:       borrower.Hex(),
		Mode:          cfg.Mode,
		Guard:         cfg.Guard.Hex(),
		HasLoan:       v.HasLoan,
		HasCollateral: v.HasCollateral,
		Receipts:      []receiptJSON{},
		History:       historyState(v.HistoryComplete),
		ProtectCheck:  checkJSON{WouldSucceed: v.ProtectCheck.WouldSucceed, RevertReason: v.ProtectCheck.RevertReason},
	}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	if v.HealthFactor != nil {
		hf := loan.FormatHealthFactor(v.HealthFactor)
		resp.HealthFactor = &hf
	}
	if l := v.Liquidation; l != nil {
		resp.Liquidation = &liquidationJSON{
			TxHash: l.TxHash.Hex(), BlockNumber: l.BlockNumber, Liquidator: l.Liquidator.Hex(), StockSymbol: l.StockSymbol,
			StockDecimals: int(l.StockDecimals), DebtRepaid: l.DebtRepaid.String(), CollateralSeized: l.CollateralSeized.String(), RestoredPremiumRay: l.RestoredPremiumRay.String(),
		}
	}
	for _, rc := range v.Receipts {
		resp.Receipts = append(resp.Receipts, receiptJSON{
			TxHash:       rc.TxHash.Hex(),
			BlockNumber:  rc.BlockNumber,
			Caller:       rc.Caller.Hex(),
			HealthFactor: loan.FormatHealthFactor(rc.HealthFactor),

			HealthFactorBefore: loan.FormatHealthFactor(rc.HealthFactorBefore),
			Borrower:           rc.Borrower.Hex(),
			StockReserveID:     rc.StockReserveID,
			StockSymbol:        rc.StockSymbol,
			StockDecimals:      int(rc.StockDecimals),
			Repay:              rc.Repay.String(),
			StockWithdrawn:     rc.StockWithdrawn.String(),
			StockSold:          rc.StockSold.String(),
			StockResupplied:    rc.StockResupplied.String(),
			UsdcReceived:       rc.UsdcReceived.String(),
			OraclePrice:        rc.OraclePrice.String(),
			TwapPrice:          rc.TwapPrice.String(),
			FloorPrice:         rc.FloorPrice.String(),
			Fee:                rc.Fee.String(),
			Tip:                rc.Tip.String(),
		})
	}
	return resp
}

func historyState(complete bool) string {
	if complete {
		return "complete"
	}
	return "reading"
}

// writeNotDeployed is the answer of every guard route while no guard is deployed. It is never a 500.
func writeNotDeployed(w http.ResponseWriter) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not deployed yet"})
}

// The read deadlines: how long one request may run before the server ends its chain reads itself, by mode. Each is below the page server's call limit
// for the same mode (web/lib/apiClient.ts: FORK_CALL_TIMEOUT_MS 30 s, CALL_TIMEOUT_MS 10 s; a test reads both), so a hang ends here first with a deadline
// (502) and not with the caller's abort (499). A cold fork read takes 7 s alone, so the fork value leaves room for that. Both values live here.
const (
	ForkReadDeadline    = 25 * time.Second
	MainnetReadDeadline = 8 * time.Second
)

// ReadDeadlineFor is the deadline of a server in the given mode. Any mode that is not the fork gets the shorter one.
func ReadDeadlineFor(mode config.Mode) time.Duration {
	if mode == config.ModeFork {
		return ForkReadDeadline
	}
	return MainnetReadDeadline
}

type startedKey struct{}

// withReadDeadline gives every request one context that ends after d. Every read route uses it, because it wraps the whole mux.
// The mux sets r.Pattern on the copy the handlers see; it is copied back so the access log still names the route.
func withReadDeadline(d time.Duration, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		ctx, cancel := context.WithTimeout(nodeguard.WithSession(context.WithValue(r.Context(), startedKey{}, time.Now())), d)
		defer cancel()
		inner := r.WithContext(ctx)
		next.ServeHTTP(w, inner)
		r.Pattern = inner.Pattern
	})
}

// StatusClientClosed is the status for a request its own caller cancelled (the nginx convention). Nobody reads it; it keeps
// a page that dropped its own read out of the failures a run counts.
const StatusClientClosed = 499

// chainReadFailed answers a failed chain read. It is 499 only when the incoming request's own context was cancelled by its caller;
// the server's own deadline (ReadDeadlineFor) and a real failure of the chain read stay 502.
func chainReadFailed(w http.ResponseWriter, r *http.Request) {
	if errors.Is(r.Context().Err(), context.Canceled) {
		if started, ok := r.Context().Value(startedKey{}).(time.Time); ok {
			log.Printf("client closed request after %dms", time.Since(started).Milliseconds())
		} else {
			log.Printf("client closed request")
		}
		writeJSON(w, StatusClientClosed, map[string]string{"error": "client closed request"})
		return
	}
	writeJSON(w, http.StatusBadGateway, map[string]string{"error": "chain read failed"})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}
