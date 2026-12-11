package server_test

import (
	"context"
	"encoding/json"
	"errors"
	"math/big"
	"net/http"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/server"
)

type guardJSON struct {
	Block        uint64  `json:"block"`
	Address      string  `json:"address"`
	Label        string  `json:"label"`
	HasLoan      bool    `json:"hasLoan"`
	Guard        string  `json:"guard"`
	Spoke        string  `json:"spoke"`
	Giver        string  `json:"giver"`
	Taker        string  `json:"taker"`
	HealthFactor *string `json:"healthFactor"`
	Rule         struct {
		Active      bool   `json:"active"`
		Trigger     string `json:"trigger"`
		Target      string `json:"target"`
		TriggerWad  string `json:"triggerWad"`
		StockID     int    `json:"stockReserveId"`
		StockSymbol string `json:"stockSymbol"`
	} `json:"rule"`
	Approvals struct {
		Giver bool `json:"giver"`
		Taker bool `json:"taker"`
	} `json:"approvals"`
	AllowanceLeft string `json:"allowanceLeft"`
	Supplied      string `json:"supplied"`
	MinSlice      string `json:"minSlice"`
	Limits        struct {
		MinTriggerWad   string `json:"minTriggerWad"`
		MaxTriggerWad   string `json:"maxTriggerWad"`
		MinTargetGapWad string `json:"minTargetGapWad"`
		MaxTargetWad    string `json:"maxTargetWad"`
	} `json:"limits"`
	Status struct {
		Kind  string `json:"kind"`
		Stock string `json:"stock"`
	} `json:"status"`
	StuckReason string `json:"stuckReason"`
	Holdings    []struct {
		ReserveID int    `json:"reserveId"`
		Symbol    string `json:"symbol"`
		Decimals  int    `json:"decimals"`
		Supplied  string `json:"supplied"`
	} `json:"holdings"`
}

type guardReader struct {
	fakeReader
	guard loan.GuardView
	after loan.AfterView
	err   error
	// seen records the arguments of the last ReadAfter call.
	seen *afterCall
}

type afterCall struct {
	action  string
	reserve int
	amount  *big.Int
}

func (g guardReader) ReadPageGuard(context.Context, common.Address) (loan.GuardView, error) {
	return g.guard, g.err
}

func (g guardReader) ReadAfter(_ context.Context, _ common.Address, action string, reserve int, amount *big.Int) (loan.AfterView, error) {
	if g.seen != nil {
		*g.seen = afterCall{action, reserve, amount}
	}
	return g.after, g.err
}

func wad(s string) *big.Int {
	v, _ := new(big.Int).SetString(s, 10)
	return v
}

func activeGuard() loan.GuardView {
	return loan.GuardView{
		Block:   69_147_129,
		HasLoan: true, HealthFactor: wad("1100000000000000000"),
		Rule:  loan.Rule{Trigger: wad("1150000000000000000"), Target: wad("1255000000000000000"), GuardedStock: 5, Active: true},
		Giver: common.HexToAddress("0x01"), Taker: common.HexToAddress("0x02"), GiverApproved: true, TakerApproved: false,
		AllowanceLeft: big.NewInt(500), Supplied: big.NewInt(900), MinSlice: big.NewInt(40), DebtUnits: big.NewInt(1_000_000),
		Holdings: []loan.StockHolding{{ReserveID: 5, Symbol: "NVDAc", Decimals: 8, Supplied: big.NewInt(900)}},
		Status:   loan.StatusResult{Kind: loan.StatusApprovalsRemoved},
		// Distinct values, so a swap between any two bounds fails.
		Limits: loan.GuardLimits{MinTrigger: wad("1130000000000000000"), MaxTrigger: wad("1360000000000000000"), MinTargetGap: wad("60000000000000000"), MaxTarget: wad("1610000000000000000")},
	}
}

// deployedCfg is a config with a guard deployed: the guard routes answer nothing without one.
func deployedCfg() config.Config {
	c := testCfg()
	c.Guard = common.HexToAddress("0xAA")
	return c
}

func guardGet(t *testing.T, r guardReader, path string) (int, guardJSON, string) {
	t.Helper()
	code, body := get(t, server.New(deployedCfg(), r), path)
	var out guardJSON
	_ = json.Unmarshal([]byte(body), &out)
	return code, out, body
}

func TestGuardRoute_showsRuleApprovalsAndStatus(t *testing.T) {
	code, g, body := guardGet(t, guardReader{guard: activeGuard()}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusOK {
		t.Fatalf("code %d: %s", code, body)
	}
	if !g.Rule.Active || g.Rule.StockSymbol != "NVDAc" || g.Rule.StockID != 5 {
		t.Errorf("rule %+v", g.Rule)
	}
	// The trigger shows every decimal it has, never rounded: a trigger shown lower than the real one misstates when the guard acts.
	if g.Rule.Trigger != "1.15" || g.Rule.Target != "1.255" || g.Rule.TriggerWad != "1150000000000000000" {
		t.Errorf("trigger %q target %q wad %q", g.Rule.Trigger, g.Rule.Target, g.Rule.TriggerWad)
	}
	if g.Limits.MinTriggerWad != "1130000000000000000" || g.Limits.MaxTriggerWad != "1360000000000000000" ||
		g.Limits.MinTargetGapWad != "60000000000000000" || g.Limits.MaxTargetWad != "1610000000000000000" {
		t.Errorf("limits %+v", g.Limits)
	}
	if !g.Approvals.Giver || g.Approvals.Taker {
		t.Errorf("approvals %+v", g.Approvals)
	}
	if g.Status.Kind != "approvalsRemoved" || g.AllowanceLeft != "500" || g.Supplied != "900" || g.MinSlice != "40" {
		t.Errorf("status %+v allowance %s supplied %s minSlice %s", g.Status, g.AllowanceLeft, g.Supplied, g.MinSlice)
	}
	if g.HealthFactor == nil || *g.HealthFactor != "1.10" {
		t.Errorf("health factor %v", g.HealthFactor)
	}
	if len(g.Holdings) != 1 || g.Holdings[0].Symbol != "NVDAc" || g.Holdings[0].Decimals != 8 {
		t.Errorf("holdings %+v", g.Holdings)
	}
	// The block every figure above was read at: the page takes a verdict only from an answer that names it.
	if g.Block != 69_147_129 {
		t.Errorf("block %d", g.Block)
	}
}

type checkReader struct {
	guardReader
	check loan.GuardCheck
}

func (c checkReader) ReadGuardCheck(context.Context, common.Address) (loan.GuardCheck, error) {
	return c.check, c.err
}

// The 5 s check: the position at one block, named.
func TestGuardCheckRoute_carriesThePositionAndItsBlock(t *testing.T) {
	r := checkReader{check: loan.GuardCheck{Block: 69_147_129, HasLoan: true, HealthFactor: wad("1260000000000000000"), DebtUnits: big.NewInt(60_000)}}
	code, body := get(t, server.New(deployedCfg(), r), "/api/guard/0x000000000000000000000000000000000000dEaD/check")
	if code != http.StatusOK || body != `{"block":69147129,"hasLoan":true,"healthFactorWad":"1260000000000000000","debtUnits":"60000"}`+"\n" {
		t.Errorf("code %d body %q", code, body)
	}
	r = checkReader{check: loan.GuardCheck{Block: 7, DebtUnits: new(big.Int)}}
	if _, body := get(t, server.New(deployedCfg(), r), "/api/guard/0x000000000000000000000000000000000000dEaD/check"); body != `{"block":7,"hasLoan":false,"healthFactorWad":null,"debtUnits":"0"}`+"\n" {
		t.Errorf("no loan: %q", body)
	}
	failing := checkReader{guardReader: guardReader{err: errors.New("down")}}
	if code, _ := get(t, server.New(deployedCfg(), failing), "/api/guard/0x000000000000000000000000000000000000dEaD/check"); code == http.StatusOK {
		t.Error("a failed check must not answer 200")
	}
}

func TestGuardRoute_ruleOffHasNoRuleFigures(t *testing.T) {
	view := loan.GuardView{HasLoan: true, HealthFactor: wad("1200000000000000000"), Rule: loan.Rule{Trigger: new(big.Int), Target: new(big.Int)},
		AllowanceLeft: new(big.Int), Supplied: new(big.Int), MinSlice: new(big.Int), Status: loan.StatusResult{Kind: loan.StatusOff}}
	_, g, _ := guardGet(t, guardReader{guard: view}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	if g.Rule.Active || g.Status.Kind != "off" {
		t.Fatalf("rule %+v status %+v", g.Rule, g.Status)
	}
}

func TestGuardRoute_badAddress(t *testing.T) {
	code, _, _ := guardGet(t, guardReader{}, "/api/guard/nope")
	if code != http.StatusBadRequest {
		t.Fatalf("code %d", code)
	}
}

func TestGuardRoute_readErrorNeverLeaksTheRPCAddress(t *testing.T) {
	r := guardReader{err: errors.New("dial https://provider.example/v2/SECRET-KEY-1 failed")}
	code, _, body := guardGet(t, r, "/api/guard/0x000000000000000000000000000000000000dEaD")
	if code != http.StatusBadGateway || strings.Contains(body, "SECRET") {
		t.Fatalf("code %d body %s", code, body)
	}
}

func TestAfterRoute_withdrawShowsNowAndAfterRoundedDown(t *testing.T) {
	var seen afterCall
	r := guardReader{after: loan.AfterView{HasLoan: true, Now: wad("1500000000000000000"), After: wad("1399999999999999999")}, seen: &seen}
	code, body := get(t, server.New(deployedCfg(), r), "/api/after/0x000000000000000000000000000000000000dEaD?action=withdraw&reserve=5&amount=40000000")
	if code != http.StatusOK {
		t.Fatalf("code %d: %s", code, body)
	}
	var out struct {
		Now     string  `json:"now"`
		After   *string `json:"after"`
		Allowed bool    `json:"allowed"`
	}
	_ = json.Unmarshal([]byte(body), &out)
	if out.Now != "1.50" || out.After == nil || *out.After != "1.39" {
		t.Fatalf("now %s after %v", out.Now, out.After)
	}
	if out.Allowed {
		t.Error("1.39 is under the 1.4 page limit; a withdraw must not be allowed")
	}
	if seen.action != "withdraw" || seen.reserve != 5 || seen.amount.Int64() != 40000000 {
		t.Errorf("call %+v", seen)
	}
}

func TestAfterRoute_exactlyAtTheLimitIsAllowed(t *testing.T) {
	r := guardReader{after: loan.AfterView{HasLoan: true, Now: wad("1500000000000000000"), After: wad("1400000000000000000")}}
	_, body := get(t, server.New(deployedCfg(), r), "/api/after/0x000000000000000000000000000000000000dEaD?action=withdraw&reserve=5&amount=1")
	var out struct {
		Allowed bool `json:"allowed"`
	}
	_ = json.Unmarshal([]byte(body), &out)
	if !out.Allowed {
		t.Fatal("1.40 is on the limit and must be allowed")
	}
}

func TestAfterRoute_repayToZeroDebtIsAllowedAndHasNoHealthFactor(t *testing.T) {
	r := guardReader{after: loan.AfterView{HasLoan: true, Now: wad("1100000000000000000")}}
	_, body := get(t, server.New(deployedCfg(), r), "/api/after/0x000000000000000000000000000000000000dEaD?action=repay&reserve=7&amount=5")
	var out struct {
		After   *string `json:"after"`
		Allowed bool    `json:"allowed"`
	}
	_ = json.Unmarshal([]byte(body), &out)
	if out.After != nil || !out.Allowed {
		t.Fatalf("after %v allowed %v", out.After, out.Allowed)
	}
}

func TestAfterRoute_badInput(t *testing.T) {
	for _, path := range []string{
		"/api/after/0x000000000000000000000000000000000000dEaD?action=borrow&reserve=5&amount=1",
		"/api/after/0x000000000000000000000000000000000000dEaD?action=withdraw&reserve=x&amount=1",
		"/api/after/0x000000000000000000000000000000000000dEaD?action=withdraw&reserve=5&amount=-1",
		"/api/after/0x000000000000000000000000000000000000dEaD?action=withdraw&reserve=5&amount=abc",
	} {
		if code, _ := get(t, server.New(deployedCfg(), guardReader{}), path); code != http.StatusBadRequest {
			t.Errorf("%s: code %d", path, code)
		}
	}
}

func TestGuardRoute_protectPreviewCarriesTheRepayAndTheSliceWhenProtectWouldRun(t *testing.T) {
	g := activeGuard()
	g.ProtectPreview = &loan.ProtectPreview{Repay: big.NewInt(123_000_000), Slice: big.NewInt(45_000_000)}
	_, _, body := guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	var out struct {
		ProtectPreview *struct {
			Repay        string `json:"repay"`
			Slice        string `json:"slice"`
			RestToWallet bool   `json:"restToWallet"`
		} `json:"protectPreview"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || out.ProtectPreview == nil || out.ProtectPreview.Repay != "123000000" || out.ProtectPreview.Slice != "45000000" || out.ProtectPreview.RestToWallet {
		t.Errorf("preview %+v, err %v, body %s", out.ProtectPreview, err, body)
	}
	// A frozen guarded stock: the guard's plan sends the unsold rest to the borrower's wallet, and the page is told.
	g.ProtectPreview = &loan.ProtectPreview{Repay: big.NewInt(124_000_000), Slice: big.NewInt(46_000_000), RestToWallet: true}
	_, _, frozen := guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	out.ProtectPreview = nil
	if err := json.Unmarshal([]byte(frozen), &out); err != nil || out.ProtectPreview == nil || !out.ProtectPreview.RestToWallet || out.ProtectPreview.Repay != "124000000" {
		t.Errorf("frozen preview %+v, err %v, body %s", out.ProtectPreview, err, frozen)
	}
	_, _, bare := guardGet(t, guardReader{guard: activeGuard()}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	if strings.Contains(bare, "protectPreview") {
		t.Errorf("no preview expected: %s", bare)
	}
}

// A normal wait goes to the page as a wait with its time, with distinct values: end 1795651425, budget left 4,250,000
// and a minimum repay of 5,000,000 USDC units. A cooldown wait carries no budget figures.
func TestGuardRoute_normalWaits_carryTheirTimeAndBudget(t *testing.T) {
	g := activeGuard()
	g.Limits.MinRepay = big.NewInt(5_000_000)
	g.Status = loan.StatusResult{Kind: loan.StatusWaiting}
	g.Wait = &loan.Wait{Kind: loan.WaitWindow, EndsAt: 1795651425, BudgetLeft: big.NewInt(4_250_000)}
	_, _, body := guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	var out struct {
		Status struct{ Kind string } `json:"status"`
		Wait   map[string]any        `json:"wait"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil {
		t.Fatal(err)
	}
	if out.Status.Kind != "waiting" || out.Wait["kind"] != "window" || out.Wait["endsAt"] != float64(1795651425) || out.Wait["budgetLeft"] != "4250000" || out.Wait["minRepay"] != "5000000" {
		t.Errorf("window wait %v status %q", out.Wait, out.Status.Kind)
	}
	g.Wait = &loan.Wait{Kind: loan.WaitCooldown, EndsAt: 1795651999}
	_, _, body = guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	out.Wait = nil
	_ = json.Unmarshal([]byte(body), &out)
	if out.Wait["kind"] != "cooldown" || out.Wait["endsAt"] != float64(1795651999) || out.Wait["budgetLeft"] != nil {
		t.Errorf("cooldown wait %v", out.Wait)
	}
}

// The page shows "Guard cannot act" from this field, never from the stuck reason text. It is absent when the guard can act.
func TestGuardRoute_cannotActCarriesTheCauseOnlyWhenSet(t *testing.T) {
	g := activeGuard()
	g.Status = loan.StatusResult{Kind: loan.StatusStuck}
	g.StuckReason = "Loan is below 1. The allowance limits this protect, so it cannot bring the loan back."
	g.CannotAct = "allowance"
	_, _, body := guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	var out struct {
		CannotAct string `json:"cannotAct"`
	}
	if err := json.Unmarshal([]byte(body), &out); err != nil || out.CannotAct != "allowance" {
		t.Errorf("cannotAct %q, err %v, body %s", out.CannotAct, err, body)
	}
	g.CannotAct = ""
	_, _, bare := guardGet(t, guardReader{guard: g}, "/api/guard/0x000000000000000000000000000000000000dEaD")
	if strings.Contains(bare, "cannotAct") {
		t.Errorf("no cannotAct expected: %s", bare)
	}
}

func TestGuardRoute_saysIfTheStockIsTheOnlyCollateral(t *testing.T) {
	for _, only := range []bool{true, false} {
		view := activeGuard()
		view.StockIsOnlyCollateral = only
		_, _, body := guardGet(t, guardReader{guard: view}, "/api/guard/0x000000000000000000000000000000000000dEaD")
		want := `"stockIsOnlyCollateral":` + map[bool]string{true: "true", false: "false"}[only]
		if !strings.Contains(body, want) {
			t.Errorf("only=%v: %s", only, body)
		}
	}
}
