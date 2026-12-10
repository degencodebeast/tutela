package server

import (
	"context"
	"fmt"
	"math/big"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/ethereum/go-ethereum/common"

	"tutela/backend/internal/config"
	"tutela/backend/internal/loan"
)

func capture() (*[]string, func(string, ...any)) {
	var lines []string
	return &lines, func(format string, args ...any) { lines = append(lines, fmt.Sprintf(format, args...)) }
}

const secretValue = "SECRETVALUE"
const someAddress = "0x00000000000000000000000000000000000dEaD1"

func chain(t *testing.T, logf func(string, ...any)) http.Handler {
	t.Helper()
	inner := New(config.Config{Guard: common.Address{0xAA}}, stubReader{}) // a guard is deployed, so the loan route reads
	guarded, err := RequireBearer(secretValue, "", inner)
	if err != nil {
		t.Fatal(err)
	}
	return AccessLog(logf, guarded)
}

type stubReader struct{}

func (stubReader) Read(_ context.Context, _ common.Address) (loan.View, error) {
	return loan.View{}, nil
}

func (stubReader) ReadHealth(_ context.Context, _ common.Address) (loan.HealthView, error) {
	return loan.HealthView{}, nil
}

func (stubReader) ReadPageGuard(_ context.Context, _ common.Address) (loan.GuardView, error) {
	return loan.GuardView{}, nil
}

func (stubReader) ReadAfter(_ context.Context, _ common.Address, _ string, _ int, _ *big.Int) (loan.AfterView, error) {
	return loan.AfterView{}, nil
}

func TestAccessLogOffWhenNoLogFunction(t *testing.T) {
	lines, _ := capture()
	h := chain(t, nil)
	req := httptest.NewRequest("GET", "/api/loan/"+someAddress, nil)
	req.Header.Set("Authorization", "Bearer "+secretValue)
	h.ServeHTTP(httptest.NewRecorder(), req)
	if len(*lines) != 0 {
		t.Fatalf("logged with no log function: %q", *lines)
	}
}

func TestAccessLogRecordsRoutePatternAndStatusNeverAnAddress(t *testing.T) {
	lines, logf := capture()
	h := chain(t, logf)

	ok := httptest.NewRequest("GET", "/api/loan/"+someAddress+"?x=secretquery", nil)
	ok.Header.Set("Authorization", "Bearer "+secretValue)
	h.ServeHTTP(httptest.NewRecorder(), ok)
	refused := httptest.NewRequest("GET", "/api/loan/"+someAddress, nil) // no secret: 401, never reaches the mux
	h.ServeHTTP(httptest.NewRecorder(), refused)
	other := httptest.NewRequest("GET", "/somewhere/"+someAddress, nil)
	other.Header.Set("Authorization", "Bearer "+secretValue)
	h.ServeHTTP(httptest.NewRecorder(), other)

	want := []string{"api GET /api/loan/:address 200", "api GET /api/loan/:address 401", "api GET (unmatched) 404"}
	if len(*lines) != 3 {
		t.Fatalf("log lines = %q, want %q", *lines, want)
	}
	for i, l := range *lines {
		if l != want[i] {
			t.Errorf("line %d = %q, want %q", i, l, want[i])
		}
		low := strings.ToLower(l)
		if strings.Contains(low, "dead") || strings.Contains(l, "SECRETVALUE") || strings.Contains(l, "secretquery") {
			t.Errorf("log line carries an address, a header value or a query: %q", l)
		}
	}
}

func TestAccessLogNamesTheGuardAndAfterRoutesByPattern(t *testing.T) {
	lines, logf := capture()
	h := chain(t, logf)
	for _, path := range []string{"/api/guard/" + someAddress, "/api/after/" + someAddress + "?action=withdraw&reserve=5&amount=1"} {
		req := httptest.NewRequest("GET", path, nil)
		req.Header.Set("Authorization", "Bearer "+secretValue)
		h.ServeHTTP(httptest.NewRecorder(), req)
	}
	want := []string{"api GET /api/guard/:address 200", "api GET /api/after/:address 200"}
	if len(*lines) != 2 || (*lines)[0] != want[0] || (*lines)[1] != want[1] {
		t.Fatalf("log lines = %q, want %q", *lines, want)
	}
}

func (stubReader) ReadBorrowAfter(context.Context, common.Address, *big.Int, *loan.Deposit) (loan.AfterView, error) {
	return loan.AfterView{}, nil
}

func (stubReader) ReadBorrowRate(context.Context) (*big.Int, error) { return new(big.Int), nil }

func (stubReader) ReadStockReserves(context.Context) ([]loan.StockReserve, error) { return nil, nil }
