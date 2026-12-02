package weekend

import (
	"bytes"
	"encoding/json"
	"math/big"
	"os"
	"strconv"
	"testing"

	"tutela/backend/internal/health"
	"tutela/backend/internal/loan"
)

// The fixture ties the Go stress to the spoke's own calculation. This test is the one place the expected health
// factors come from: it builds each loan, stresses it with Stress and checks that testdata/stress-cases.json says the
// same (STRESS_FIXTURE_UPDATE=1 rewrites the file). contracts/test/fork/StressSpoke.t.sol builds the same loans on the
// fork at the pinned block, checks that the prices and collateral factors in the file are the spoke's, lowers each
// stock reserve's price by each move and compares the spoke's getUserAccountData health factor with the expected one.
// So a stale file fails here, and a Go formula that departs from the spoke fails there.
const stressFixtureFile = "testdata/stress-cases.json"

type fixtureStock struct {
	Reserve   int    `json:"reserve"`
	Symbol    string `json:"symbol"`
	Amount    string `json:"amount"`    // token units, 8 decimals
	PriceE8   string `json:"priceE8"`   // the spoke's price at the pinned block
	FactorBps int    `json:"factorBps"` // the spoke's collateral factor
}

type fixtureCase struct {
	Name   string         `json:"name"`
	Stocks []fixtureStock `json:"stocks"`
	// USDC supplied as collateral (6 decimals), its price and the spoke's collateral factor for it.
	UsdcAmount    string `json:"usdcAmount"`
	UsdcPriceE8   string `json:"usdcPriceE8"`
	UsdcFactorBps int    `json:"usdcFactorBps"`
	Borrow        string `json:"borrow"` // USDC units, 6 decimals
	MovesBps      []int  `json:"movesBps"`
	// ExpectedHf is the Go stress at each move, WAD, in the order of MovesBps.
	ExpectedHf []string `json:"expectedHf"`
}

type fixtureFile struct {
	Cases []fixtureCase `json:"cases"`
}

func bigOf(t *testing.T, s string) *big.Int {
	t.Helper()
	n, ok := new(big.Int).SetString(s, 10)
	if !ok {
		t.Fatalf("not a number: %q", s)
	}
	return n
}

func (c fixtureCase) inputs(t *testing.T) loan.Inputs {
	var coll []health.Collateral
	for _, s := range c.Stocks {
		coll = append(coll, health.Collateral{Symbol: s.Symbol, Stock: true, Amount: bigOf(t, s.Amount), Decimals: 8, PriceE8: bigOf(t, s.PriceE8), FactorBps: uint16(s.FactorBps)})
	}
	if c.UsdcAmount != "0" {
		coll = append(coll, health.Collateral{Symbol: "USDC", Amount: bigOf(t, c.UsdcAmount), Decimals: 6, PriceE8: bigOf(t, c.UsdcPriceE8), FactorBps: uint16(c.UsdcFactorBps)})
	}
	return loan.Inputs{HasLoan: true, Collateral: coll, Debt: health.Debt{Units: bigOf(t, c.Borrow), Decimals: 6, PriceE8: bigOf(t, c.UsdcPriceE8)}}
}

// Prices and collateral factors are the spoke's at the pinned block (read with cast; the Foundry test re-checks them).
func stressCases(t *testing.T) fixtureFile {
	aapl := fixtureStock{Reserve: 0, Symbol: "AAPLc", PriceE8: "35508359116", FactorBps: 7800}
	nvda := fixtureStock{Reserve: 5, Symbol: "NVDAc", PriceE8: "14991560217", FactorBps: 7000}
	with := func(s fixtureStock, amount string) fixtureStock { s.Amount = amount; return s }
	cases := []fixtureCase{
		{Name: "NVDAc only", Stocks: []fixtureStock{with(nvda, "1000000000")}, UsdcAmount: "0", Borrow: "900000000"},
		{Name: "two stocks", Stocks: []fixtureStock{with(aapl, "500000000"), with(nvda, "500000000")}, UsdcAmount: "0", Borrow: "700000000"},
		{Name: "stock and USDC collateral", Stocks: []fixtureStock{with(nvda, "1000000000")}, UsdcAmount: "500000000", Borrow: "1000000000"},
	}
	for i := range cases {
		cases[i].UsdcPriceE8, cases[i].UsdcFactorBps = "99987442", 0
		cases[i].MovesBps = []int{0, 262, 1250}
		in := cases[i].inputs(t)
		for _, bps := range cases[i].MovesBps {
			cases[i].ExpectedHf = append(cases[i].ExpectedHf, Stress(in, big.NewRat(int64(bps), 100)).String())
		}
	}
	return fixtureFile{Cases: cases}
}

func TestStressFixtureIsCurrent(t *testing.T) {
	want, err := json.MarshalIndent(stressCases(t), "", "  ")
	if err != nil {
		t.Fatal(err)
	}
	want = append(want, '\n')
	if ok, _ := strconv.ParseBool(os.Getenv("STRESS_FIXTURE_UPDATE")); ok {
		if err := os.WriteFile(stressFixtureFile, want, 0o644); err != nil {
			t.Fatal(err)
		}
		return
	}
	got, err := os.ReadFile(stressFixtureFile)
	if err != nil {
		t.Fatal(err)
	}
	if !bytes.Equal(got, want) {
		t.Fatalf("%s is stale: rerun this test with STRESS_FIXTURE_UPDATE=1 and run StressSpoke.t.sol against the new file", stressFixtureFile)
	}
}

func TestStressFixtureLowersEveryCaseAtEveryMove(t *testing.T) {
	for _, c := range stressCases(t).Cases {
		var prev *big.Int
		for i, hf := range c.ExpectedHf {
			now := bigOf(t, hf)
			if prev != nil && now.Cmp(prev) >= 0 {
				t.Errorf("%s: move %d bps gave %s, not under %s", c.Name, c.MovesBps[i], hf, prev)
			}
			prev = now
		}
	}
}
