package server

import (
	"context"
	"log"
	"math/big"
	"net/http"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/gap"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/weekend"
)

// WeekendSource answers the weekend line for one address.
type WeekendSource interface {
	Read(ctx context.Context, borrower common.Address) (weekend.View, error)
}

// Option adds an optional part to the API.
type Option func(*options)

type options struct {
	weekend WeekendSource
	gaps    gap.Source
	// readDeadline is how long one request may run before its chain reads are ended with a deadline (502, not 499).
	readDeadline time.Duration
}

// WithGaps serves GET /api/gap from the given source.
func WithGaps(g gap.Source) Option { return func(o *options) { o.gaps = g } }

// WithReadDeadline sets the time one request may run (tests use a short one); the default is ReadDeadlineFor(cfg.Mode).
func WithReadDeadline(d time.Duration) Option { return func(o *options) { o.readDeadline = d } }

// WithWeekend serves GET /api/weekend/{address}.
func WithWeekend(w WeekendSource) Option { return func(o *options) { o.weekend = w } }

type weekendStockJSON struct {
	Symbol        string  `json:"symbol"`
	AavePriceUsd  string  `json:"aavePriceUsd"`
	EstimateUsd   *string `json:"estimatePriceUsd"`
	Source        string  `json:"source"`
	ChangePercent *string `json:"changePercent"`
	// Held: the loan holds this stock. AgeSeconds is the age of the estimate, null when there is none.
	Held       bool   `json:"held"`
	AgeSeconds *int64 `json:"ageSeconds"`
}

type weekendResponse struct {
	Address string      `json:"address"`
	Mode    config.Mode `json:"mode"`
	Label   string      `json:"label,omitempty"`
	State   string      `json:"state"`
	HasLoan bool        `json:"hasLoan"`
	// WarningWindow is true from 24 h before a feed pause starts until it ends; PauseStart and PauseEnd (RFC 3339
	// UTC) are that pause's times from the feed pause calendar, null outside the window.
	WarningWindow bool    `json:"warningWindow"`
	PauseStart    *string `json:"pauseStart"`
	PauseEnd      *string `json:"pauseEnd"`
	// AsOf is the server clock (RFC 3339 UTC), set in the window. HealthFactorStressed is the health factor with every
	// stock collateral reserve priced lower by StressPercent (the largest reopen move of any of the 8 stocks, over
	// StressWindow), set before the pause starts when a move is known.
	AsOf                   *string            `json:"asOf"`
	HealthFactorStressed   *string            `json:"healthFactorStressed"`
	StressPercent          *string            `json:"stressPercent"`
	StressWindow           *string            `json:"stressWindow"`
	HealthFactor           *string            `json:"healthFactor"`
	HealthFactorAtEstimate *string            `json:"healthFactorAtEstimate"`
	Stocks                 []weekendStockJSON `json:"stocks"`
	// While the feeds are paused: the oldest guarded feed's age, whether the guard can still act (age at most 25 h),
	// and when it stops being able to act (RFC 3339 UTC). Null otherwise. The guard acts again at PauseEnd.
	GuardCanAct         *bool   `json:"guardCanAct"`
	GuardFeedAgeSeconds *int64  `json:"guardFeedAgeSeconds"`
	GuardStopsAt        *string `json:"guardStopsAt"`
}

func registerWeekendRoute(mux *http.ServeMux, cfg config.Config, src WeekendSource) {
	mux.HandleFunc("GET /api/weekend/{address}", func(w http.ResponseWriter, r *http.Request) {
		raw := r.PathValue("address")
		if !common.IsHexAddress(raw) {
			writeJSON(w, http.StatusBadRequest, map[string]string{"error": "not an address"})
			return
		}
		borrower := common.HexToAddress(raw)
		view, err := src.Read(r.Context(), borrower)
		if err != nil {
			log.Printf("weekend read failed for %s: %v", borrower.Hex(), err)
			chainReadFailed(w, r)
			return
		}
		writeJSON(w, http.StatusOK, toWeekendResponse(cfg, borrower, view))
	})
}

func toWeekendResponse(cfg config.Config, borrower common.Address, v weekend.View) weekendResponse {
	resp := weekendResponse{Address: borrower.Hex(), Mode: cfg.Mode, State: string(v.State), HasLoan: v.HasLoan, Stocks: []weekendStockJSON{}}
	if cfg.Mode == config.ModeFork {
		resp.Label = cfg.ForkLabel
	}
	resp.WarningWindow = v.WarningWindow
	if v.PauseStart != nil {
		s := v.PauseStart.UTC().Format(time.RFC3339)
		resp.PauseStart = &s
	}
	if v.PauseEnd != nil {
		e := v.PauseEnd.UTC().Format(time.RFC3339)
		resp.PauseEnd = &e
	}
	if v.WarningWindow {
		a := v.Now.UTC().Format(time.RFC3339)
		resp.AsOf = &a
	}
	if v.HealthFactorStressed != nil && v.Stress != nil {
		hf, pct, win := loan.FormatHealthFactor(v.HealthFactorStressed), stressPercentText(v.Stress.Percent), v.Stress.Window
		resp.HealthFactorStressed, resp.StressPercent, resp.StressWindow = &hf, &pct, &win
	}
	if v.HealthFactorNow != nil {
		hf := loan.FormatHealthFactor(v.HealthFactorNow)
		resp.HealthFactor = &hf
	}
	if v.HealthFactorAtEstimate != nil {
		hf := loan.FormatHealthFactor(v.HealthFactorAtEstimate)
		resp.HealthFactorAtEstimate = &hf
	}
	if v.GuardCanAct != nil && v.GuardFeedAge != nil && v.GuardStopsAt != nil {
		age, stops := int64(*v.GuardFeedAge/time.Second), v.GuardStopsAt.UTC().Format(time.RFC3339)
		resp.GuardCanAct, resp.GuardFeedAgeSeconds, resp.GuardStopsAt = v.GuardCanAct, &age, &stops
	}
	for _, s := range v.Stocks {
		row := weekendStockJSON{Symbol: s.Symbol, AavePriceUsd: s.Aave.FloatString(2), Source: string(s.Source), Held: s.Held}
		if s.Estimate != nil {
			est := s.Estimate.FloatString(2)
			row.EstimateUsd = &est
			change := s.ChangePercent
			row.ChangePercent = &change
			age := int64(s.Age / time.Second)
			row.AgeSeconds = &age
		}
		resp.Stocks = append(resp.Stocks, row)
	}
	return resp
}

// stressPercentText is the percent with two decimals and no trailing zeros: 2.62, 12.5, 3.
func stressPercentText(p *big.Rat) string {
	t := p.FloatString(2)
	t = strings.TrimRight(t, "0")
	return strings.TrimSuffix(t, ".")
}
