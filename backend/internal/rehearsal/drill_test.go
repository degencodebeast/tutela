package rehearsal_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"tutela/backend/internal/rehearsal"
)

// Every field of the sample has its own value, so a swap between two fields fails the comparison.
func sampleReceipt() rehearsal.ReceiptFields {
	return rehearsal.ReceiptFields{
		Borrower:           "0x1111111111111111111111111111111111111111",
		Caller:             "0x2222222222222222222222222222222222222222",
		Stock:              "5",
		Repay:              "101000000",
		StockWithdrawn:     "202000000",
		StockSold:          "303000000",
		StockResupplied:    "404000000",
		UsdcReceived:       "505000000",
		OraclePrice:        "606000000000000000000",
		TwapPrice:          "707000000000000000000",
		FloorPrice:         "808000000000000000000",
		Fee:                "909",
		Tip:                "1010",
		HealthFactorBefore: "1104000000000000000",
		HealthFactorAfter:  "1253000000000000000",
	}
}

func sampleDrill() rehearsal.Drill {
	r := sampleReceipt()
	return rehearsal.Drill{
		Label:       rehearsal.Label,
		PinnedBlock: 62300000,
		Guard:       "0x3333333333333333333333333333333333333333",
		Borrower:    r.Borrower,
		Stock:       "NVDAc",
		Trigger:     "1.15",
		Target:      "1.25",
		Steps: []rehearsal.Step{
			{Name: "staged", Block: 62300010, OraclePrice: "18000000000", PoolPrice: "180000000000000000000", HealthFactor: "1300000000000000000"},
			{Name: "fell", Block: 62300020, OraclePrice: "15300000000", PoolPrice: "153000000000000000000", HealthFactor: "1105000000000000000"},
			{Name: "protected", Block: 62300030, OraclePrice: "15300000000", PoolPrice: "152900000000000000000", HealthFactor: "1253000000000000000"},
		},
		Protect: rehearsal.Protect{
			TxHash:      "0x" + strings.Repeat("ab", 32),
			BlockNumber: 62300029,
			BuilderCode: true,
			Receipt:     r,
		},
	}
}

func TestValidate_aCompleteDrill_passes(t *testing.T) {
	d := sampleDrill()
	if err := d.Validate(); err != nil {
		t.Fatal(err)
	}
}

func TestValidate_refusesWhatMakesTheFileNotPublicOrNotFork(t *testing.T) {
	cases := map[string]func(d *rehearsal.Drill){
		"no fork label":           func(d *rehearsal.Drill) { d.Label = "" },
		"wrong label":             func(d *rehearsal.Drill) { d.Label = "mainnet data" },
		"short tx hash":           func(d *rehearsal.Drill) { d.Protect.TxHash = "0xabc" },
		"no steps":                func(d *rehearsal.Drill) { d.Steps = nil },
		"no builder code":         func(d *rehearsal.Drill) { d.Protect.BuilderCode = false },
		"a home path in a field":  func(d *rehearsal.Drill) { d.Stock = "/Users/someone/x" },
		"a url in a field":        func(d *rehearsal.Drill) { d.Guard = "http://127.0.0.1:8545" },
		"empty receipt field":     func(d *rehearsal.Drill) { d.Protect.Receipt.Tip = "" },
		"health not raised":       func(d *rehearsal.Drill) { d.Protect.Receipt.HealthFactorAfter = d.Protect.Receipt.HealthFactorBefore },
		"first step not healthy":  func(d *rehearsal.Drill) { d.Steps[0].HealthFactor = "1100000000000000000" },
		"stale pinned block zero": func(d *rehearsal.Drill) { d.PinnedBlock = 0 },
	}
	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			d := sampleDrill()
			mutate(&d)
			if err := d.Validate(); err == nil {
				t.Fatal("Validate accepted it")
			}
		})
	}
}

func TestCompareReceipt_equalFieldsPass_andEachFieldDifferenceIsFound(t *testing.T) {
	d := sampleDrill()
	chain := sampleReceipt()
	if err := d.CompareReceipt("0x"+strings.Repeat("ab", 32), 62300029, chain); err != nil {
		t.Fatal(err)
	}
	fields := map[string]func(r *rehearsal.ReceiptFields){
		"borrower": func(r *rehearsal.ReceiptFields) { r.Borrower, r.Caller = r.Caller, r.Borrower },
		"repay":    func(r *rehearsal.ReceiptFields) { r.Repay, r.Fee = r.Fee, r.Repay },
		"sold":     func(r *rehearsal.ReceiptFields) { r.StockSold, r.StockWithdrawn = r.StockWithdrawn, r.StockSold },
		"tip":      func(r *rehearsal.ReceiptFields) { r.Tip = "1011" },
		"hf after": func(r *rehearsal.ReceiptFields) { r.HealthFactorAfter = r.HealthFactorBefore },
		"floor":    func(r *rehearsal.ReceiptFields) { r.FloorPrice, r.TwapPrice = r.TwapPrice, r.FloorPrice },
	}
	for name, mutate := range fields {
		t.Run(name, func(t *testing.T) {
			c := sampleReceipt()
			mutate(&c)
			if err := d.CompareReceipt("0x"+strings.Repeat("ab", 32), 62300029, c); err == nil {
				t.Fatal("a changed field was not found")
			}
		})
	}
	if err := d.CompareReceipt("0x"+strings.Repeat("cd", 32), 62300029, chain); err == nil {
		t.Fatal("another transaction hash was accepted")
	}
	if err := d.CompareReceipt("0x"+strings.Repeat("ab", 32), 62300030, chain); err == nil {
		t.Fatal("another block was accepted")
	}
}

func TestCompareSteps_theHealthFactorBeforeMatchesTheReceiptWithinATenthOfAPercent(t *testing.T) {
	d := sampleDrill()
	// The step right before the protect is "fell": 1.105; the receipt says 1.104: 0.09% apart, so it is accepted only inside the stated bound.
	d.Protect.Receipt.HealthFactorBefore = "1104000000000000000"
	if err := d.CompareSteps(); err != nil {
		t.Fatal(err)
	}
	d.Protect.Receipt.HealthFactorBefore = "1000000000000000000"
	if err := d.CompareSteps(); err == nil {
		t.Fatal("a receipt health factor before far from the last step was accepted")
	}
}

func TestLoadAndWrite_roundTrip_andTheCommittedDrillIsValid(t *testing.T) {
	path := filepath.Join(t.TempDir(), "drill.json")
	d := sampleDrill()
	if err := rehearsal.Write(path, d); err != nil {
		t.Fatal(err)
	}
	back, err := rehearsal.Load(path)
	if err != nil {
		t.Fatal(err)
	}
	a, _ := json.Marshal(d)
	b, _ := json.Marshal(back)
	if string(a) != string(b) {
		t.Fatal("round trip changed the drill")
	}
	// The committed recording, when there is one, passes the same checks.
	committed := filepath.Join("..", "..", "..", "docs", "drill", "drill.json")
	if _, err := os.Stat(committed); err == nil {
		c, err := rehearsal.Load(committed)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.Validate(); err != nil {
			t.Fatalf("committed drill: %v", err)
		}
	}
}
