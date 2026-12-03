// Package server is the HTTP API the page reads. It holds the RPC address; no response ever contains it.
package server

import (
	"context"
	"encoding/json"
	"errors"
	"log"
	"net/http"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
)

// LoanReader reads one loan's view.
type LoanReader interface {
	Read(ctx context.Context, borrower common.Address) (loan.View, error)
	ReadHealth(ctx context.Context, borrower common.Address) (loan.HealthView, error)
	GuardReader
}

type loanResponse struct {
	Address      string        `json:"address"`
	Mode         config.Mode   `json:"mode"`
	Label        string        `json:"label,omitempty"`
	Guard        string        `json:"guard"`
	HasLoan      bool          `json:"hasLoan"`
	HealthFactor *string       `json:"healthFactor"`
	Receipts     []receiptJSON `json:"receipts"`
	ProtectCheck checkJSON     `json:"protectCheck"`
}

type receiptJSON struct {
	TxHash       string `json:"txHash"`
	BlockNumber  uint64 `json:"blockNumber"`
	Caller       string `json:"caller"`
	HealthFactor string `json:"healthFactor"`
}

type checkJSON struct {
	WouldSucceed bool   `json:"wouldSucceed"`
	RevertReason string `json:"revertReason,omitempty"`
}

// New returns the API handler.
func New(cfg config.Config, reader LoanReader, opts ...Option) http.Handler {
	var o options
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
	if o.weekend != nil {
		registerWeekendRoute(mux, cfg, o.weekend)
	}
	return mux
}

func toResponse(cfg config.Config, borrower common.Address, v loan.View) loanResponse {
	resp := loanResponse{
		Address:      borrower.Hex(),
		Mode:         cfg.Mode,
		Guard:        cfg.Guard.Hex(),
		HasLoan:      v.HasLoan,
		Receipts:     []receiptJSON{},
		ProtectCheck: checkJSON{WouldSucceed: v.ProtectCheck.WouldSucceed, RevertReason: v.ProtectCheck.RevertReason},
	}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	if v.HealthFactor != nil {
		hf := loan.FormatHealthFactor(v.HealthFactor)
		resp.HealthFactor = &hf
	}
	for _, rc := range v.Receipts {
		resp.Receipts = append(resp.Receipts, receiptJSON{
			TxHash:       rc.TxHash.Hex(),
			BlockNumber:  rc.BlockNumber,
			Caller:       rc.Caller.Hex(),
			HealthFactor: loan.FormatHealthFactor(rc.HealthFactor),
		})
	}
	return resp
}

// writeNotDeployed is the answer of every guard route while no guard is deployed. It is never a 500.
func writeNotDeployed(w http.ResponseWriter) {
	writeJSON(w, http.StatusNotFound, map[string]string{"error": "Not deployed yet"})
}

// StatusClientClosed is the status for a request its own caller cancelled (the nginx convention). Nobody reads it; it keeps
// a page that dropped its own read out of the failures a run counts.
const StatusClientClosed = 499

// chainReadFailed answers a failed chain read. It is 499 only when the incoming request's own context was cancelled by its caller;
// a server deadline and a real failure of the chain read stay 502.
func chainReadFailed(w http.ResponseWriter, r *http.Request) {
	if errors.Is(r.Context().Err(), context.Canceled) {
		log.Printf("client closed request")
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
