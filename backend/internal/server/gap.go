package server

import (
	"fmt"
	"math"
	"net/http"

	"tutela/backend/internal/gap"
)

type gapJSON struct {
	Symbol      string `json:"symbol"`
	Percent     string `json:"percent"`
	Direction   string `json:"direction"`
	Date        string `json:"date"`
	HistoryFrom string `json:"historyFrom"`
	Before      string `json:"before"`
	After       string `json:"after"`
}

// registerGapRoute serves the worst overnight gap per stock. It takes no address and reads no chain.
func registerGapRoute(mux *http.ServeMux, src gap.Source) {
	mux.HandleFunc("GET /api/gap", func(w http.ResponseWriter, r *http.Request) {
		if src == nil {
			writeJSON(w, http.StatusServiceUnavailable, map[string]string{"error": "Not ready"})
			return
		}
		out := []gapJSON{}
		for _, g := range src.All() {
			dir := "up"
			if g.Percent < 0 {
				dir = "down"
			}
			out = append(out, gapJSON{
				Symbol:      g.Symbol,
				Percent:     fmt.Sprintf("%.2f", math.Abs(g.Percent)),
				Direction:   dir,
				Date:        g.Date,
				HistoryFrom: g.HistoryFrom,
				Before:      fmt.Sprintf("%.2f", g.Before),
				After:       fmt.Sprintf("%.2f", g.After),
			})
		}
		writeJSON(w, http.StatusOK, map[string]any{"window": src.Window(), "stocks": out})
	})
}
