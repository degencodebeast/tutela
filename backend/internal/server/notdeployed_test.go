package server_test

import (
	"context"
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

// failingReader fails the test when a loan or guard read is attempted.
type failingReader struct{ t *testing.T }

func (f failingReader) Read(context.Context, common.Address) (loan.View, error) {
	f.t.Error("the guard route read the chain while no guard is deployed")
	return loan.View{}, errors.New("must not be called")
}

func (f failingReader) ReadHealth(context.Context, common.Address) (loan.HealthView, error) {
	return loan.HealthView{}, nil
}

func (f failingReader) ReadPageGuard(context.Context, common.Address) (loan.GuardView, error) {
	f.t.Error("the guard route read the chain while no guard is deployed")
	return loan.GuardView{}, errors.New("must not be called")
}

func (f failingReader) ReadAfter(context.Context, common.Address, string, int, *big.Int) (loan.AfterView, error) {
	f.t.Error("the after route read the chain while no guard is deployed")
	return loan.AfterView{}, errors.New("must not be called")
}

func mainnetNoGuard() config.Config {
	return config.Config{Mode: config.ModeMainnet, ChainID: 8453}
}

func TestLoanRoute_noGuardDeployed_answersNotDeployedYet(t *testing.T) {
	h := server.New(mainnetNoGuard(), failingReader{t})
	code, body := get(t, h, "/api/loan/0x00000000000000000000000000000000000000a1")
	if code != http.StatusNotFound {
		t.Fatalf("status %d, want 404", code)
	}
	if !strings.Contains(body, "Not deployed yet") {
		t.Fatalf("body %q", body)
	}
}

func TestGuardAndAfterRoutes_noGuardDeployed_answerNotDeployedYetAndReadNothing(t *testing.T) {
	h := server.New(mainnetNoGuard(), failingReader{t})
	for _, path := range []string{
		"/api/guard/0x00000000000000000000000000000000000000a1",
		"/api/after/0x00000000000000000000000000000000000000a1?action=withdraw&reserve=5&amount=1",
	} {
		code, body := get(t, h, path)
		if code != http.StatusNotFound || !strings.Contains(body, "Not deployed yet") {
			t.Errorf("%s: status %d body %q", path, code, body)
		}
	}
}

func TestHealthRoute_noGuardDeployed_stillAnswersAndCarriesNoForkLabel(t *testing.T) {
	h := server.New(mainnetNoGuard(), fakeReader{})
	code, body := get(t, h, "/api/health/0x00000000000000000000000000000000000000a1")
	if code != http.StatusOK {
		t.Fatalf("status %d: %s", code, body)
	}
	if strings.Contains(body, `"label"`) || !strings.Contains(body, `"mode":"mainnet"`) {
		t.Fatalf("mainnet health must carry no label: %s", body)
	}
}

func TestReader_noGuardDeployed_neverReadsTheChain(t *testing.T) {
	r := loan.NewReader(nil, mainnetNoGuard())
	if _, err := r.Read(context.Background(), common.Address{1}); !errors.Is(err, loan.ErrGuardNotDeployed) {
		t.Fatalf("got %v, want ErrGuardNotDeployed", err)
	}
}

func TestRoutesMapReaderNotDeployedError_toNotDeployedYetNot500(t *testing.T) {
	// A guard config with a reader that reports no guard (for example a config swapped at run time).
	cfg := mainnetNoGuard()
	cfg.Guard = common.Address{0xAA}
	h := server.New(cfg, notDeployedReader{})
	code, body := get(t, h, "/api/loan/0x00000000000000000000000000000000000000a1")
	if code != http.StatusNotFound || !strings.Contains(body, "Not deployed yet") {
		t.Fatalf("status %d body %q", code, body)
	}
}

type notDeployedReader struct{ fakeReader }

func (notDeployedReader) Read(context.Context, common.Address) (loan.View, error) {
	return loan.View{}, loan.ErrGuardNotDeployed
}

func (f failingReader) ReadBorrowAfter(context.Context, common.Address, *big.Int, *loan.Deposit) (loan.AfterView, error) {
	f.t.Error("the after route read the chain while no guard is deployed")
	return loan.AfterView{}, errors.New("must not be called")
}

func (f failingReader) ReadBorrowRate(context.Context) (*big.Int, error) {
	return nil, errors.New("not used")
}

func (f failingReader) ReadStockReserves(context.Context) ([]loan.StockReserve, error) {
	return nil, nil
}
