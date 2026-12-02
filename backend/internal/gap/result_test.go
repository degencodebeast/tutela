package gap_test

import (
	"testing"

	"tutela/backend/internal/gap"
)

const sample = `{"window":{"from":"2026-09-01T00:00:00Z","to":"2026-12-01T00:00:00Z","fromBlock":11,"toBlock":22,"text":"Chainlink feed data on Base, Sep 1 to Dec 1, 2026"},
"source":{"spoke":"0xa","oracle":"0xb","note":"n"},
"stocks":[{"symbol":"NVDA","reserve":5,"proxy":"0xp","aggregators":["0x1","0x2"],"historyFrom":"2026-09-02","updates":7,"percent":"-3.41","date":"2026-10-12","before":"190.25","after":"183.76"}],
"largest":{"symbol":"NVDA","percent":"-3.41","date":"2026-10-12"}}`

func TestResultServesItsStocksAsASource(t *testing.T) {
	r, err := gap.ParseResult([]byte(sample))
	if err != nil {
		t.Fatal(err)
	}
	src, err := gap.FromResult(r)
	if err != nil {
		t.Fatal(err)
	}
	if src.Window() != "Chainlink feed data on Base, Sep 1 to Dec 1, 2026" {
		t.Fatalf("window %q", src.Window())
	}
	got := src.All()
	if len(got) != 1 || got[0].Symbol != "NVDA" || got[0].Percent != -3.41 || got[0].Date != "2026-10-12" ||
		got[0].Before != 190.25 || got[0].After != 183.76 || got[0].HistoryFrom != "2026-09-02" {
		t.Fatalf("%+v", got)
	}
}

func TestParseResultRefusesAnEmptyOrBrokenFile(t *testing.T) {
	if _, err := gap.ParseResult([]byte(`{}`)); err == nil {
		t.Fatal("empty result accepted")
	}
	if _, err := gap.ParseResult([]byte(`nope`)); err == nil {
		t.Fatal("broken result accepted")
	}
}
