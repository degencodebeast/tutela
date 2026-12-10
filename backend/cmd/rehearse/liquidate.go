package main

import (
	"errors"
	"flag"
	"fmt"
	"math/big"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/core/types"
	"github.com/ethereum/go-ethereum/crypto"

	"tutela/backend/internal/fork"
	"tutela/backend/internal/loan"
)

// Aave's value unit: 1e26 is one US dollar (FORK_FACTS, the liquidation dust rule). A debt value is in ray (a further 1e27).
var (
	valueUnit = new(big.Int).Exp(big.NewInt(10), big.NewInt(26), nil)
	rayUnit   = new(big.Int).Exp(big.NewInt(10), big.NewInt(53), nil)
)

// morphoBlue holds the USDC a fork liquidator needs; the fork impersonates it for one transfer.
var morphoBlue = common.HexToAddress("0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb")

const debtReserveUSDC = 7

type liquidationFact struct {
	HealthBefore     string `json:"healthBefore"`
	HealthAfter      string `json:"healthAfter"`
	DebtBefore       string `json:"debtUsdBefore"`
	DebtAfter        string `json:"debtUsdAfter"`
	CollateralBefore string `json:"collateralUsdBefore"`
	CollateralAfter  string `json:"collateralUsdAfter"`
	Closed           bool   `json:"debtClosed"`
	TxHash           string `json:"txHash,omitempty"`
	Liquidator       string `json:"liquidator,omitempty"`
	// DebtRepaid (USDC units) and StockSeized (stock units) are read from the spoke's own LiquidationCall log, not from the page's path.
	DebtRepaid  string `json:"debtRepaid,omitempty"`
	StockSeized string `json:"stockSeized,omitempty"`
	// PremiumRestoredRay is the premium debt the call also restored, in ray, from the same log (word 6).
	PremiumRestoredRay string `json:"premiumRestoredRay,omitempty"`
}

func usd(v, unit *big.Int) string {
	cents := new(big.Int).Div(new(big.Int).Mul(v, big.NewInt(100)), unit)
	return fmt.Sprintf("%d.%02d", new(big.Int).Div(cents, big.NewInt(100)), new(big.Int).Mod(cents, big.NewInt(100)))
}

func wadText(v *big.Int) string {
	if v.Cmp(new(big.Int).Lsh(big.NewInt(1), 255)) >= 0 {
		return "none" // no debt: the spoke reports the largest number
	}
	x := new(big.Int).Div(v, big.NewInt(1e12))
	return fmt.Sprintf("%d.%04d", new(big.Int).Div(x, big.NewInt(1e6)), new(big.Int).Mod(x, big.NewInt(1e6)).Int64()/100)
}

// liquidationFacts turns the account data before and after a liquidation into the lines the narration reads.
func liquidationFacts(before, after loan.AccountData) liquidationFact {
	return liquidationFact{
		HealthBefore: wadText(before.HealthFactor), HealthAfter: wadText(after.HealthFactor),
		DebtBefore: usd(before.TotalDebtValueRay, rayUnit), DebtAfter: usd(after.TotalDebtValueRay, rayUnit),
		CollateralBefore: usd(before.TotalCollateralValue, valueUnit), CollateralAfter: usd(after.TotalCollateralValue, valueUnit),
		Closed: after.TotalDebtValueRay.Sign() == 0,
	}
}

var liquidateABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(`[
 {"type":"function","name":"liquidationCall","stateMutability":"nonpayable","inputs":[{"name":"c","type":"uint256"},{"name":"d","type":"uint256"},{"name":"u","type":"address"},{"name":"amt","type":"uint256"},{"name":"s","type":"bool"}],"outputs":[]},
 {"type":"function","name":"approve","stateMutability":"nonpayable","inputs":[{"name":"s","type":"address"},{"name":"a","type":"uint256"}],"outputs":[{"name":"","type":"bool"}]},
 {"type":"function","name":"transfer","stateMutability":"nonpayable","inputs":[{"name":"to","type":"address"},{"name":"a","type":"uint256"}],"outputs":[{"name":"","type":"bool"}]}]`))
	if err != nil {
		panic(err)
	}
	return a
}()

// liquidate makes a real liquidation call on the fork from a fresh liquidator, as any account may on Aave. Fork only.
func (e *env) liquidate(args []string) error {
	fs := flag.NewFlagSet("liquidate", flag.ExitOnError)
	borrowerFlag := fs.String("borrower", "", "loan under 1.00")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrowerFlag) {
		return errors.New("borrower is not an address")
	}
	borrower := common.HexToAddress(*borrowerFlag)
	before, err := loan.ReadAccountData(e.ctx, e.eth, e.cfg.Spoke, borrower)
	if err != nil {
		return err
	}
	if before.HealthFactor.Cmp(big.NewInt(1e18)) >= 0 {
		return fmt.Errorf("the loan is not liquidatable: health factor %s", wadText(before.HealthFactor))
	}
	k, err := crypto.GenerateKey()
	if err != nil {
		return err
	}
	who := crypto.PubkeyToAddress(k.PublicKey) // dropped at once: impersonated on the fork
	if err := fork.FundAccount(e.ctx, e.client, e.cfg, who); err != nil {
		return err
	}
	for _, a := range []common.Address{who, morphoBlue} {
		if err := e.client.CallContext(e.ctx, nil, "anvil_impersonateAccount", a); err != nil {
			return errors.New("impersonate failed")
		}
	}
	if err := e.client.CallContext(e.ctx, nil, "anvil_setBalance", morphoBlue, hexutil.EncodeBig(big.NewInt(1e18))); err != nil {
		return errors.New("fund the lender failed")
	}
	steps := []struct {
		from, to common.Address
		method   string
		args     []any
	}{
		{morphoBlue, usdcToken, "transfer", []any{who, big.NewInt(5_000_000e6)}},
		{who, usdcToken, "approve", []any{e.cfg.Spoke, new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))}},
	}
	wait := fork.Wait{Interval: 200 * time.Millisecond, Cap: 5 * time.Minute}
	for _, s := range steps {
		data, err := liquidateABI.Pack(s.method, s.args...)
		if err != nil {
			return err
		}
		if _, err := fork.SendWait(e.ctx, e.client, s.from, s.to, data, wait); err != nil {
			return fmt.Errorf("%s: %w", s.method, err)
		}
	}
	maxUint := new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))
	data, err := liquidateABI.Pack("liquidationCall", big.NewInt(nvdacReserve), big.NewInt(debtReserveUSDC), borrower, maxUint, false)
	if err != nil {
		return err
	}
	hash, err := fork.SendWait(e.ctx, e.client, who, e.cfg.Spoke, data, wait)
	if err != nil {
		return fmt.Errorf("the liquidation call: %w", err)
	}
	after, err := loan.ReadAccountData(e.ctx, e.eth, e.cfg.Spoke, borrower)
	if err != nil {
		return err
	}
	f := liquidationFacts(before, after)
	f.TxHash, f.Liquidator = hash.Hex(), who.Hex()
	receipt, err := e.eth.TransactionReceipt(e.ctx, hash)
	if err != nil {
		return errors.New("read the liquidation receipt failed")
	}
	if f.DebtRepaid, f.StockSeized, err = liquidationAmounts(receipt.Logs, e.cfg.Spoke); err != nil {
		return err
	}
	if f.PremiumRestoredRay, err = liquidationPremiumRay(receipt.Logs, e.cfg.Spoke); err != nil {
		return err
	}
	return e.out.Encode(f)
}

// snapshot and revert let one loan face the same fall twice: with the guard, then without it. Fork only.
func (e *env) snapshot() error {
	var id string
	if err := e.client.CallContext(e.ctx, &id, "evm_snapshot"); err != nil {
		return errors.New("snapshot failed")
	}
	return e.out.Encode(map[string]string{"snapshot": id})
}

func (e *env) revert(args []string) error {
	fs := flag.NewFlagSet("revert", flag.ExitOnError)
	id := fs.String("id", "", "snapshot id")
	_ = fs.Parse(args)
	var ok bool
	if err := e.client.CallContext(e.ctx, &ok, "evm_revert", *id); err != nil || !ok {
		return errors.New("revert failed")
	}
	return e.out.Encode(map[string]bool{"reverted": true})
}

// liquidationAmounts reads the debt repaid and the stock seized from the spoke's LiquidationCall log: data words 2 and 7.
func liquidationAmounts(logs []*types.Log, spoke common.Address) (debt, stock string, err error) {
	topic := crypto.Keccak256Hash([]byte("LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"))
	for _, l := range logs {
		if l.Address != spoke || len(l.Topics) != 4 || l.Topics[0] != topic || len(l.Data) != 32*10 {
			continue
		}
		word := func(i int) string { return new(big.Int).SetBytes(l.Data[32*i : 32*(i+1)]).String() }
		return word(2), word(7), nil
	}
	return "", "", errors.New("the liquidation receipt has no LiquidationCall log")
}

// liquidationPremiumRay is the premium debt restored by the spoke's LiquidationCall (the third word of the premium delta), in ray.
func liquidationPremiumRay(logs []*types.Log, spoke common.Address) (string, error) {
	topic := crypto.Keccak256Hash([]byte("LiquidationCall(uint256,uint256,address,address,bool,uint256,uint256,(int256,int256,uint256),uint256,uint256,uint256)"))
	for _, l := range logs {
		if l.Address != spoke || len(l.Topics) != 4 || l.Topics[0] != topic || len(l.Data) != 32*10 {
			continue
		}
		return new(big.Int).SetBytes(l.Data[32*6 : 32*7]).String(), nil
	}
	return "", errors.New("the liquidation receipt has no LiquidationCall log")
}
