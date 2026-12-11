package main

import (
	"math/big"
	"testing"

	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"

	"tutela/backend/internal/loan"
)

func n(s string) *big.Int { v, _ := new(big.Int).SetString(s, 10); return v }

// The pool's price is the truth the rehearsal starts from. When the pool trades under the oracle (a rally the pool has not
// followed), the helper moves the oracle down to the pool: moving the pool up needs USDC the fork helper does not hold.
func TestOracleAtPool_priceInOracleUnits(t *testing.T) {
	// 149.50 USDC per stock (18 decimals), USDC at 1.0001 (8 decimals) -> stock at 149.51495 (8 decimals).
	got := oracleAtPool(n("149500000000000000000"), n("100010000"))
	if want := n("14951495000"); got.Cmp(want) != 0 {
		t.Fatalf("oracle %s, want %s", got, want)
	}
}

func TestPoolUnderOracle_onlyWhenThePoolPriceIsLower(t *testing.T) {
	usdc := n("100000000")     // 1.00
	oracle := n("15000000000") // 150.00
	if !poolUnderOracle(n("149000000000000000000"), oracle, usdc) {
		t.Fatal("149 under 150 was not seen")
	}
	if poolUnderOracle(n("150000000000000000000"), oracle, usdc) || poolUnderOracle(n("151000000000000000000"), oracle, usdc) {
		t.Fatal("a pool at or over the oracle was called under it")
	}
}

func acct(hf, debt, coll string) loan.AccountData {
	return loan.AccountData{HealthFactor: n(hf), TotalDebtValueRay: n(debt), TotalCollateralValue: n(coll), BorrowCount: big.NewInt(1), ActiveCollateralCount: big.NewInt(1)}
}

// A liquidation as the narration reads it: debt and collateral in dollars before and after, so the audience sees what the
// liquidator took. Distinct values in every field, so a swap between two fields fails.
func TestLiquidationFacts_dollarsBeforeAndAfter(t *testing.T) {
	before := acct("930000000000000000", "81700000000000000000000000000000000000000000000000000000", "117300000000000000000000000000") // debt in ray: 817.00 dollars, collateral 1173.00 collateral
	after := acct("0", "0", "21500000000000000000000000000")                                                                           // 0 debt, 215.00 collateral
	f := liquidationFacts(before, after)
	if f.DebtBefore != "817.00" || f.DebtAfter != "0.00" || f.CollateralBefore != "1173.00" || f.CollateralAfter != "215.00" {
		t.Fatalf("facts %+v", f)
	}
	if f.HealthBefore != "0.9300" || !f.Closed {
		t.Fatalf("facts %+v", f)
	}
}

func TestLiquidationFacts_partialIsNotClosed(t *testing.T) {
	f := liquidationFacts(acct("930000000000000000", "81700000000000000000000000000000000000000000000000000000", "117300000000000000000000000000"), acct("1240000000000000000", "40000000000000000000000000000000000000000000000000000000", "60000000000000000000000000000"))
	if f.Closed || f.HealthAfter != "1.2400" {
		t.Fatalf("facts %+v", f)
	}
}

func TestLiquidationAmounts_readsTheDebtAndTheStockFromTheSpokesLog(t *testing.T) {
	spoke := common.HexToAddress("0x5")
	topic := crypto.Keccak256Hash([]byte("LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"))
	data := make([]byte, 32*10)
	for i := 0; i < 10; i++ {
		data[32*i+31] = byte(10 + i) // each word has its own value: word 2 is 12, word 7 is 17
	}
	other := &types.Log{Address: common.HexToAddress("0x6"), Topics: []common.Hash{topic, {}, {}, {}}, Data: data}
	right := &types.Log{Address: spoke, Topics: []common.Hash{topic, {}, {}, {}}, Data: data}
	debt, stock, err := liquidationAmounts([]*types.Log{other, right}, spoke)
	if err != nil || debt != "12" || stock != "17" {
		t.Fatalf("debt %s stock %s err %v", debt, stock, err)
	}
	if _, _, err := liquidationAmounts([]*types.Log{other}, spoke); err == nil {
		t.Fatal("a log of another contract was taken")
	}
}

func TestLiquidationPremiumRay_readsWordSixOfTheSpokesLog(t *testing.T) {
	spoke := common.HexToAddress("0x5")
	topic := crypto.Keccak256Hash([]byte("LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"))
	data := make([]byte, 32*10)
	for i := 0; i < 10; i++ {
		data[32*i+31] = byte(10 + i) // word 6 is 16
	}
	right := &types.Log{Address: spoke, Topics: []common.Hash{topic, {}, {}, {}}, Data: data}
	got, err := liquidationPremiumRay([]*types.Log{right}, spoke)
	if err != nil || got != "16" {
		t.Fatalf("premium %s err %v", got, err)
	}
}

func TestWadText_noDebtReadsNoDebt(t *testing.T) {
	if got := wadText(new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))); got != "No debt" {
		t.Fatalf("got %s", got)
	}
}
