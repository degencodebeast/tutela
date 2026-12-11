package server_test

import (
	"context"
	"encoding/json"
	"math/big"
	"net/http"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/loan"
	"tutela/backend/internal/nodeguard"
	"tutela/backend/internal/server"
)

const borrowerPath = "0x000000000000000000000000000000000000dEaD"

type borrowSeen struct {
	amount  *big.Int
	deposit *loan.Deposit
	calls   int
}

type borrowReader struct {
	guardReader
	view loan.AfterView
	rate *big.Int
	seen *borrowSeen
	// stocks is what ReadStockReserves returns.
	stocks []loan.StockReserve
}

func (b borrowReader) ReadBorrowAfter(_ context.Context, _ common.Address, amount *big.Int, d *loan.Deposit) (loan.AfterView, error) {
	if b.seen != nil {
		*b.seen = borrowSeen{amount: amount, deposit: d, calls: b.seen.calls + 1}
	}
	return b.view, b.err
}

func (b borrowReader) ReadBorrowRate(context.Context) (*big.Int, error) { return b.rate, b.err }

func (b borrowReader) ReadStockReserves(context.Context) ([]loan.StockReserve, error) {
	return b.stocks, b.err
}

type afterOut struct {
	HasLoan bool    `json:"hasLoan"`
	Now     string  `json:"now"`
	After   *string `json:"after"`
	Allowed bool    `json:"allowed"`
}

func borrowGet(t *testing.T, r borrowReader, query string) (int, afterOut, string) {
	t.Helper()
	code, body := get(t, server.New(deployedCfg(), r), "/api/after/"+borrowerPath+"?"+query)
	var out afterOut
	_ = json.Unmarshal([]byte(body), &out)
	return code, out, body
}

// A new borrower: no loan, so no "now"; the answer is the health factor after deposit and borrow.
func TestAfterRoute_borrowWithDeposit_passesBothLegsAndShowsAfter(t *testing.T) {
	var seen borrowSeen
	r := borrowReader{view: loan.AfterView{After: wad("1500000000000000001")}, seen: &seen}
	code, out, body := borrowGet(t, r, "action=borrow&reserve=7&amount=25000000&depositReserve=5&depositAmount=10000000")
	if code != http.StatusOK || out.After == nil || *out.After != "1.50" || !out.Allowed || out.Now != "" || out.HasLoan {
		t.Fatalf("code %d body %s", code, body)
	}
	if seen.amount.Int64() != 25000000 || seen.deposit == nil || seen.deposit.ReserveID != 5 || seen.deposit.Amount.Int64() != 10000000 {
		t.Errorf("seen %+v %+v", seen, seen.deposit)
	}
}

func TestAfterRoute_borrowWithoutDeposit_hasNoDepositLeg(t *testing.T) {
	var seen borrowSeen
	r := borrowReader{view: loan.AfterView{HasLoan: true, Now: wad("1700000000000000000"), After: wad("1600000000000000000")}, seen: &seen}
	_, out, body := borrowGet(t, r, "action=borrow&reserve=7&amount=3")
	if seen.deposit != nil || out.Now != "1.70" || out.After == nil || *out.After != "1.60" || !out.HasLoan {
		t.Errorf("body %s deposit %+v", body, seen.deposit)
	}
}

func TestAfterRoute_borrowUnderTheLimitIsNotAllowed(t *testing.T) {
	r := borrowReader{view: loan.AfterView{After: wad("1399999999999999999")}}
	_, out, body := borrowGet(t, r, "action=borrow&reserve=7&amount=1")
	if out.Allowed {
		t.Errorf("allowed under 1.4: %s", body)
	}
}

func TestAfterRoute_borrowExactlyAtTheLimitIsAllowed(t *testing.T) {
	r := borrowReader{view: loan.AfterView{After: wad("1400000000000000000")}}
	_, out, body := borrowGet(t, r, "action=borrow&reserve=7&amount=1")
	if !out.Allowed {
		t.Errorf("refused at 1.4: %s", body)
	}
}

func TestAfterRoute_borrowRefusesBadInput(t *testing.T) {
	huge := "1" + "0000000000000000000000000000000000000000" // 1e40
	for _, q := range []string{
		"action=borrow&reserve=5&amount=1",                                        // only USDC is borrowed
		"action=borrow&reserve=7&amount=0",                                        // positive only
		"action=borrow&reserve=7&amount=" + huge,                                  // above the upper bound
		"action=borrow&reserve=7&amount=1&depositReserve=7&depositAmount=1",       // USDC is not a stock reserve
		"action=borrow&reserve=7&amount=1&depositReserve=99&depositAmount=1",      // unknown reserve
		"action=borrow&reserve=7&amount=1&depositReserve=5",                       // a leg needs both values
		"action=borrow&reserve=7&amount=1&depositAmount=5",                        // a leg needs both values
		"action=borrow&reserve=7&amount=1&depositReserve=5&depositAmount=0",       // positive only
		"action=borrow&reserve=7&amount=1&depositReserve=5&depositAmount=" + huge, // above the upper bound
		"action=borrow&reserve=7&amount=1&depositReserve=x&depositAmount=1",
		"action=borrow&reserve=7&amount=1&depositReserve=-1&depositAmount=1",
	} {
		var seen borrowSeen
		code, _, body := borrowGet(t, borrowReader{seen: &seen}, q)
		if code != http.StatusBadRequest || seen.calls != 0 {
			t.Errorf("%s: code %d calls %d body %s", q, code, seen.calls, body)
		}
	}
}

func TestAfterRoute_depositLegOnlyForBorrow(t *testing.T) {
	var seen borrowSeen
	code, _, _ := borrowGet(t, borrowReader{seen: &seen}, "action=withdraw&reserve=5&amount=1&depositReserve=5&depositAmount=1")
	if code != http.StatusBadRequest {
		t.Errorf("withdraw with a deposit leg: code %d", code)
	}
}

// Distinct values: the rate in RAY and the yearly percent are separate fields; each stock field differs.
func TestBorrowRoute_showsTheBorrowRateAndTheStocks(t *testing.T) {
	r := borrowReader{
		rate: wad("33325985378565037437534972"),
		stocks: []loan.StockReserve{
			{ReserveID: 5, Symbol: "NVDAc", Decimals: 8, Underlying: common.HexToAddress("0xb20000000000000000000078ee7ce2fE4908108C")},
			{ReserveID: 6, Symbol: "TSLAc", Decimals: 9, Underlying: common.HexToAddress("0x0102")},
		},
	}
	code, body := get(t, server.New(deployedCfg(), r), "/api/borrow/"+borrowerPath)
	var out struct {
		DrawnRateRay string `json:"drawnRateRay"`
		AprPercent   string `json:"aprPercent"`
		Stocks       []struct {
			ReserveID  int    `json:"reserveId"`
			Symbol     string `json:"symbol"`
			Decimals   int    `json:"decimals"`
			Underlying string `json:"underlying"`
		} `json:"stocks"`
	}
	_ = json.Unmarshal([]byte(body), &out)
	if code != http.StatusOK || out.DrawnRateRay != "33325985378565037437534972" || out.AprPercent != "3.33" || len(out.Stocks) != 2 {
		t.Fatalf("code %d body %s", code, body)
	}
	s := out.Stocks[1]
	if s.ReserveID != 6 || s.Symbol != "TSLAc" || s.Decimals != 9 || s.Underlying != common.HexToAddress("0x0102").Hex() {
		t.Errorf("stock %+v", s)
	}
}

func TestBorrowRoute_badAddress(t *testing.T) {
	code, _ := get(t, server.New(deployedCfg(), borrowReader{}), "/api/borrow/nope")
	if code != http.StatusBadRequest {
		t.Errorf("code %d", code)
	}
}

func TestBorrowRoute_chainFailureIsFixedText(t *testing.T) {
	r := borrowReader{guardReader: guardReader{err: context.DeadlineExceeded}}
	code, body := get(t, server.New(deployedCfg(), r), "/api/borrow/"+borrowerPath)
	if code != http.StatusBadGateway || strings.Contains(body, "deadline") {
		t.Errorf("code %d body %s", code, body)
	}
}

// RAY (1e27) is a yearly rate as a fraction: 0.0333 is 3.33%. The shown percent has two decimals and is rounded down,
// so 3.3999% shows 3.39% and 0.999% shows 0.99%; a rate under 0.01% shows 0.00%.
func TestBorrowRoute_rayToPercentRoundsDown(t *testing.T) {
	for ray, want := range map[string]string{
		"33999999999999999999999999":   "3.39",
		"33300000000000000000000000":   "3.33",
		"9990000000000000000000000":    "0.99",
		"99999999999999999999999":      "0.00",
		"1000000000000000000000000000": "100.00",
	} {
		code, body := get(t, server.New(deployedCfg(), borrowReader{rate: wad(ray)}), "/api/borrow/"+borrowerPath)
		var out struct {
			AprPercent string `json:"aprPercent"`
		}
		_ = json.Unmarshal([]byte(body), &out)
		if code != http.StatusOK || out.AprPercent != want {
			t.Errorf("ray %s: got %q want %q", ray, out.AprPercent, want)
		}
	}
}

// The safe borrow amount comes from the same borrow read as the 1.40 check, and only for a borrow question.
func TestAfterRoute_borrow_givesTheSafeMaxFromTheSameRead(t *testing.T) {
	r := borrowReader{view: loan.AfterView{After: wad("1500000000000000001"), SafeMax: big.NewInt(1_234_567)}}
	code, _, body := borrowGet(t, r, "action=borrow&reserve=7&amount=1&depositReserve=5&depositAmount=10000000")
	if code != http.StatusOK || !strings.Contains(body, `"maxBorrow":"1234567"`) {
		t.Fatalf("code %d body %s", code, body)
	}
}

func TestAfterRoute_borrow_noSafeMaxWhenTheReadHasNone(t *testing.T) {
	r := borrowReader{view: loan.AfterView{After: wad("1500000000000000001")}}
	_, _, body := borrowGet(t, r, "action=borrow&reserve=7&amount=1")
	if strings.Contains(body, "maxBorrow") {
		t.Errorf("body %s", body)
	}
}

// Every request is one read: its node calls all go to one node (package nodeguard), so the request's context carries a session.
type sessionReader struct {
	borrowReader
	got *bool
}

func (s sessionReader) ReadBorrowAfter(ctx context.Context, a common.Address, amount *big.Int, d *loan.Deposit) (loan.AfterView, error) {
	*s.got = nodeguard.HasSession(ctx)
	return s.borrowReader.ReadBorrowAfter(ctx, a, amount, d)
}

func TestEveryRequestIsOneRead_withItsOwnNodeSession(t *testing.T) {
	var got bool
	r := sessionReader{borrowReader: borrowReader{view: loan.AfterView{After: wad("1500000000000000001")}}, got: &got}
	borrowGet(t, borrowReader(r.borrowReader), "action=borrow&reserve=7&amount=1") // sanity: the plain reader works
	_, _ = get(t, server.New(deployedCfg(), r), "/api/after/"+borrowerPath+"?action=borrow&reserve=7&amount=1")
	if !got {
		t.Error("the request's context has no node session")
	}
}

// The server says whether the guarded stock is the loan's only collateral, in the guard answer and in the after-check answer, from data it already read.
func TestAfterRoute_saysIfTheStockIsTheOnlyCollateral(t *testing.T) {
	for _, only := range []bool{true, false} {
		r := borrowReader{view: loan.AfterView{After: wad("1500000000000000001"), StockIsOnlyCollateral: only}}
		_, out, body := borrowGet(t, r, "action=borrow&reserve=7&amount=1")
		_ = out
		want := `"stockIsOnlyCollateral":` + map[bool]string{true: "true", false: "false"}[only]
		if !strings.Contains(body, want) {
			t.Errorf("only=%v: %s", only, body)
		}
	}
}
