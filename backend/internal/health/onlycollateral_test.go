package health_test

import (
	"math/big"
	"testing"

	"tutela/backend/internal/health"
)

func TestOnlyStockCollateral(t *testing.T) {
	nvda := stock("NVDAc", 10e8, 180, 7000)
	for _, c := range []struct {
		name string
		in   []health.Collateral
		want bool
	}{
		{"one stock", []health.Collateral{nvda}, true},
		{"one stock and a stock of no amount", []health.Collateral{nvda, stock("TSLAc", 0, 250, 7000)}, true},
		{"two stocks with value", []health.Collateral{nvda, stock("TSLAc", 1e8, 250, 7000)}, false},
		{"a stock and USDC with value", []health.Collateral{nvda, usdc(5_000_000, 8500)}, false},
		{"a stock and USDC of no amount", []health.Collateral{nvda, usdc(0, 8500)}, true},
		{"USDC alone", []health.Collateral{usdc(5_000_000, 8500)}, false},
		{"a stock with no price", []health.Collateral{{Symbol: "NVDAc", Stock: true, Amount: big.NewInt(1e8), Decimals: 8, PriceE8: big.NewInt(0), FactorBps: 7000}}, false},
		{"nothing", nil, false},
	} {
		if got := health.OnlyStockCollateral(c.in); got != c.want {
			t.Errorf("%s: %v, want %v", c.name, got, c.want)
		}
	}
}
