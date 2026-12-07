// Package rehearsal holds the recorded drill: one real fall on a fork of Base, saved as a public JSON file, and the checks
// that tie the file to the run that made it. The file is fork data and says so.
package rehearsal

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"os"
	"reflect"
	"regexp"
	"strings"
)

// Label is the sentence every drill file carries.
const Label = "Fork data: recorded on a copy of Base (a local fork), not on mainnet"

// ReceiptFields are the guard's Receipt event fields as the chain holds them: decimal strings in the event's own units
// (USDC 6 decimals, the stock 8, prices USDC per whole stock with 18, health factors 18). Addresses are hex.
type ReceiptFields struct {
	Borrower           string `json:"borrower"`
	Caller             string `json:"caller"`
	Stock              string `json:"stock"`
	Repay              string `json:"repay"`
	StockWithdrawn     string `json:"stockWithdrawn"`
	StockSold          string `json:"stockSold"`
	StockResupplied    string `json:"stockResupplied"`
	UsdcReceived       string `json:"usdcReceived"`
	OraclePrice        string `json:"oraclePrice"`
	TwapPrice          string `json:"twapPrice"`
	FloorPrice         string `json:"floorPrice"`
	Fee                string `json:"fee"`
	Tip                string `json:"tip"`
	HealthFactorBefore string `json:"healthFactorBefore"`
	HealthFactorAfter  string `json:"healthFactorAfter"`
}

// Step is one point of the fall: the stock's Aave oracle price (8 decimals), the pool price (USDC per whole stock, 18
// decimals) and the loan's health factor (18 decimals), all read at Block.
type Step struct {
	Name         string `json:"name"`
	Block        uint64 `json:"block"`
	OraclePrice  string `json:"oraclePrice"`
	PoolPrice    string `json:"poolPrice"`
	HealthFactor string `json:"healthFactor"`
	Keeper       string `json:"keeper,omitempty"`
	Note         string `json:"note,omitempty"`
}

// Protect is the keeper's protect transaction.
type Protect struct {
	TxHash      string        `json:"txHash"`
	BlockNumber uint64        `json:"blockNumber"`
	BuilderCode bool          `json:"builderCodeInCalldata"`
	Receipt     ReceiptFields `json:"receipt"`
}

// Drill is the whole recording.
type Drill struct {
	Label       string  `json:"label"`
	PinnedBlock uint64  `json:"pinnedForkBlock"`
	Guard       string  `json:"guard"`
	Borrower    string  `json:"borrower"`
	Stock       string  `json:"stock"`
	Trigger     string  `json:"trigger"`
	Target      string  `json:"target"`
	Steps       []Step  `json:"steps"`
	Protect     Protect `json:"protect"`
}

var (
	hashRe  = regexp.MustCompile(`^0x[0-9a-fA-F]{64}$`)
	wholeRe = regexp.MustCompile(`^[0-9]+$`)
)

// Validate refuses a drill that is not a complete, public, fork-labelled recording of a protect that worked.
func (d Drill) Validate() error {
	if d.Label != Label {
		return errors.New("the drill must carry the fork data label")
	}
	if d.PinnedBlock == 0 {
		return errors.New("the pinned fork block is missing")
	}
	if !hashRe.MatchString(d.Protect.TxHash) {
		return errors.New("the protect transaction hash is not 66 characters of hex")
	}
	if len(d.Steps) < 3 {
		return errors.New("a drill has at least three steps: staged, fell, protected")
	}
	if !d.Protect.BuilderCode {
		return errors.New("the protect calldata must carry the Builder Code")
	}
	rv := reflect.ValueOf(d.Protect.Receipt)
	for i := 0; i < rv.NumField(); i++ {
		if rv.Field(i).String() == "" {
			return fmt.Errorf("receipt field %s is empty", rv.Type().Field(i).Name)
		}
	}
	for _, s := range d.Steps {
		for _, v := range []string{s.OraclePrice, s.PoolPrice, s.HealthFactor} {
			if !wholeRe.MatchString(v) {
				return fmt.Errorf("step %s has a value that is not a whole number: %q", s.Name, v)
			}
		}
	}
	before, after := mustBig(d.Protect.Receipt.HealthFactorBefore), mustBig(d.Protect.Receipt.HealthFactorAfter)
	if before == nil || after == nil || after.Cmp(before) <= 0 {
		return errors.New("the receipt must show the health factor raised")
	}
	trigger := wadFromDecimal(d.Trigger)
	if trigger == nil {
		return errors.New("the trigger is not a decimal number")
	}
	first := mustBig(d.Steps[0].HealthFactor)
	if first == nil || first.Cmp(trigger) <= 0 {
		return errors.New("the first step must be a loan above its trigger")
	}
	raw, err := json.Marshal(d)
	if err != nil {
		return err
	}
	text := string(raw)
	for _, bad := range []string{"/Users/", "/home/", "/private/", "://", "BASE_RPC", "PRIVATE", "mnemonic", "keystore"} {
		if strings.Contains(text, bad) {
			return fmt.Errorf("the drill holds %q: a public file must not", bad)
		}
	}
	return nil
}

// CompareReceipt checks the drill's protect against what the chain holds for the transaction: the hash, the block and every
// receipt field.
func (d Drill) CompareReceipt(txHash string, block uint64, chain ReceiptFields) error {
	if !strings.EqualFold(d.Protect.TxHash, txHash) {
		return fmt.Errorf("the drill's protect hash %s is not the chain's %s", d.Protect.TxHash, txHash)
	}
	if d.Protect.BlockNumber != block {
		return fmt.Errorf("the drill's protect block %d is not the chain's %d", d.Protect.BlockNumber, block)
	}
	want, got := reflect.ValueOf(d.Protect.Receipt), reflect.ValueOf(chain)
	for i := 0; i < want.NumField(); i++ {
		w, g := want.Field(i).String(), got.Field(i).String()
		if !strings.EqualFold(w, g) {
			return fmt.Errorf("receipt field %s: drill %s, chain %s", want.Type().Field(i).Name, w, g)
		}
	}
	return nil
}

// CompareSteps checks that the health factor before in the receipt is the one the step before the protect read, within a
// tenth of a percent (interest and one block of time pass between the read and the protect).
func (d Drill) CompareSteps() error {
	if len(d.Steps) < 2 {
		return errors.New("too few steps")
	}
	last := mustBig(d.Steps[len(d.Steps)-2].HealthFactor)
	rec := mustBig(d.Protect.Receipt.HealthFactorBefore)
	if last == nil || rec == nil {
		return errors.New("a health factor is not a number")
	}
	diff := new(big.Int).Sub(last, rec)
	diff.Abs(diff).Mul(diff, big.NewInt(1000))
	if diff.Cmp(last) > 0 {
		return fmt.Errorf("the step before the protect read %s, the receipt says %s: more than a tenth of a percent apart", last, rec)
	}
	return nil
}

// Write saves the drill, indented, with a final newline. It refuses an invalid drill.
func Write(path string, d Drill) error {
	if err := d.Validate(); err != nil {
		return err
	}
	b, err := json.MarshalIndent(d, "", "  ")
	if err != nil {
		return err
	}
	return os.WriteFile(path, append(b, '\n'), 0o644)
}

// Load reads a drill file.
func Load(path string) (Drill, error) {
	b, err := os.ReadFile(path)
	if err != nil {
		return Drill{}, err
	}
	var d Drill
	if err := json.Unmarshal(b, &d); err != nil {
		return Drill{}, err
	}
	return d, nil
}

func mustBig(s string) *big.Int {
	v, ok := new(big.Int).SetString(s, 10)
	if !ok {
		return nil
	}
	return v
}

// wadFromDecimal turns "1.15" into 1.15e18.
func wadFromDecimal(s string) *big.Int {
	r, ok := new(big.Rat).SetString(s)
	if !ok {
		return nil
	}
	r.Mul(r, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)))
	return new(big.Int).Quo(r.Num(), r.Denom())
}
