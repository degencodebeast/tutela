package gap_test

import (
	"testing"

	"tutela/backend/internal/gap"
)

func TestEmbeddedResultHasAllEightStocksAndAFall(t *testing.T) {
	r, err := gap.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	if len(r.Stocks) != 8 {
		t.Fatalf("%d stocks", len(r.Stocks))
	}
	if r.LargestFall.Symbol == "" || r.LargestFall.Percent[0] != '-' {
		t.Fatalf("largest fall %+v", r.LargestFall)
	}
	src, err := gap.FromResult(r)
	if err != nil || len(src.All()) != 8 || src.Window() != r.Window.Text {
		t.Fatalf("source: %v", err)
	}
}

// Q67d: on the committed result, NVDA's largest move is the +2.80% rise of 2026-11-23, its largest fall is the
// -2.62% of 2026-11-09, and that fall is the largest of all stocks.
func TestEmbeddedNvdaLargestMoveIsARiseAndLargestFallIsMinus262(t *testing.T) {
	r, err := gap.Embedded()
	if err != nil {
		t.Fatal(err)
	}
	var found bool
	for _, s := range r.Stocks {
		if s.Symbol == "NVDA" {
			found = true
			if s.Percent != "2.80" || s.Date != "2026-11-23" || s.FallPercent != "-2.62" || s.FallDate != "2026-11-09" {
				t.Fatalf("NVDA %+v", s)
			}
		}
	}
	if !found {
		t.Fatal("no NVDA row")
	}
	if r.Largest.Symbol != "NVDA" || r.Largest.Percent != "2.80" || r.LargestFall.Symbol != "NVDA" || r.LargestFall.Percent != "-2.62" || r.LargestFall.Date != "2026-11-09" {
		t.Fatalf("largest %+v fall %+v", r.Largest, r.LargestFall)
	}
}
