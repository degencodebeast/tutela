// Package loan reads one loan from the Aave spoke and the guard: health factor, receipts, and whether
// protect would succeed now.
package loan

import (
	"context"
	"errors"
	"fmt"
	"log"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/logindex"
	"tutela/backend/internal/rpcerr"
)

// ReceiptBlockRange bounds each log query; receipts are never read in one query from the deploy block.
const ReceiptBlockRange = 10_000

const spokeABIJSON = `[{"type":"function","name":"getUserAccountData","stateMutability":"view",
 "inputs":[{"name":"user","type":"address"}],
 "outputs":[{"name":"","type":"tuple","components":[
  {"name":"riskPremium","type":"uint256"},{"name":"avgCollateralFactor","type":"uint256"},
  {"name":"healthFactor","type":"uint256"},{"name":"totalCollateralValue","type":"uint256"},
  {"name":"totalDebtValueRay","type":"uint256"},{"name":"activeCollateralCount","type":"uint256"},
  {"name":"borrowCount","type":"uint256"}]}]}]`

// SpokeABI is the part of the spoke ABI that Tutela reads.
var SpokeABI = mustABI(spokeABIJSON)

// AccountData is the spoke's getUserAccountData result.
type AccountData struct {
	RiskPremium           *big.Int
	AvgCollateralFactor   *big.Int
	HealthFactor          *big.Int
	TotalCollateralValue  *big.Int
	TotalDebtValueRay     *big.Int
	ActiveCollateralCount *big.Int
	BorrowCount           *big.Int
}

// View is what the server shows for one address.
type View struct {
	HasLoan bool
	// HasCollateral is true for an address with no debt that still has stock supplied (a loan repaid in full, before the
	// withdraw). HasLoan stays false for it, so every reader of HasLoan keeps its meaning.
	HasCollateral bool
	HealthFactor  *big.Int // WAD; nil when the address has no loan
	Receipts      []Receipt
	// Liquidation is the latest liquidation call against the address, or nil. It is read for every address and changes no other field.
	Liquidation *Liquidation
	// HistoryComplete says the log index has read every block to the head, recently. While it is false, an empty Receipts
	// or a nil Liquidation means "not read yet", never "none". The zero value is the safe one.
	HistoryComplete bool
	ProtectCheck    ProtectCheck
}

// Receipt is one Receipt event of the guard, every field of spec 4.4. HealthFactor is the health factor after the
// protect (Aave's, after the unsold stock went back). Amounts are the event's own units: USDC with 6 decimals, the stock
// with StockDecimals, prices as USDC per whole stock with 18 decimals, health factors with 18 decimals.
type Receipt struct {
	TxHash       common.Hash
	BlockNumber  uint64
	Caller       common.Address
	HealthFactor *big.Int

	Borrower common.Address
	// StockReserveID is the reserve id of the stock sold; StockSymbol and StockDecimals describe it (filled by Read).
	StockReserveID     int
	StockSymbol        string
	StockDecimals      uint8
	Repay              *big.Int
	StockWithdrawn     *big.Int
	StockSold          *big.Int
	StockResupplied    *big.Int
	UsdcReceived       *big.Int
	OraclePrice        *big.Int
	TwapPrice          *big.Int
	FloorPrice         *big.Int
	Fee                *big.Int
	Tip                *big.Int
	HealthFactorBefore *big.Int
}

// ProtectCheck is the result of a simulated protect call for the loan.
type ProtectCheck struct {
	WouldSucceed bool
	RevertReason string
}

type Reader struct {
	eth     chain
	cfg     config.Config
	history *logindex.Index // set once by EnableHistory before the reader serves; nil: no history
	// historySlack is the index's own Margin plus MaxLag: how far behind a read's head the index may be and the history still count as complete.
	historySlack uint64
}

func NewReader(client *rpc.Client, cfg config.Config) *Reader {
	return &Reader{eth: ethclient.NewClient(client), cfg: cfg}
}

// Dial makes a reader for an RPC address that may carry a provider key. Errors from Read never contain
// the address.
func Dial(ctx context.Context, rpcURL string, cfg config.Config) (*Reader, error) {
	client, err := rpc.DialContext(ctx, rpcURL)
	if err != nil {
		return nil, errors.New("rpc dial failed")
	}
	return NewReader(client, cfg), nil
}

// simulationCaller is the sender of the page's protect check and the keeper's simulations. The guard pays the tip to
// its caller, and USDC refuses a transfer to the zero address, so a call from the zero address would fail for a loan
// that can be protected. This address has no code and is not a precompile (it is above 0x100), so the call is a plain
// call from an account. It is unexported and read through SimulationCaller, so no other package can change it.
var simulationCaller = common.HexToAddress("0x000000000000000000000000000000000000dEaD")

// SimulationCaller returns the fixed sender of simulated protect calls.
func SimulationCaller() common.Address { return simulationCaller }

// ErrGuardNotDeployed means the config names no guard. No guard read runs, and no call goes to the zero address.
var ErrGuardNotDeployed = errors.New("guard not deployed yet")

func (r *Reader) Read(ctx context.Context, borrower common.Address) (View, error) {
	if !r.cfg.GuardDeployed() {
		return View{}, ErrGuardNotDeployed
	}
	// The head first: the history counts as complete only when the index covers it. A failed head read only leaves the history incomplete.
	var head uint64
	if r.history != nil {
		head, _ = r.eth.BlockNumber(ctx)
	}
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return View{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	v := View{}
	v.HasLoan, v.HasCollateral = AccountFlags(data)
	if v.HasLoan {
		v.HealthFactor = data.HealthFactor
	}
	// Receipts and liquidations come from the log index: no log query runs here, and a log problem never fails the read.
	receipts, liquidations, complete, histErr := r.historyOf(borrower, head)
	if histErr != nil {
		log.Printf("history decode failed: %v", histErr)
	}
	v.HistoryComplete = complete
	v.Receipts = receipts
	if err = r.fillStockDecimals(ctx, v.Receipts); err != nil {
		return View{}, fmt.Errorf("receipt stock: %w", rpcerr.Safe(err))
	}
	if v.Liquidation, err = r.latestLiquidation(ctx, liquidations); err != nil {
		return View{}, fmt.Errorf("liquidations: %w", rpcerr.Safe(err))
	}
	if v.ProtectCheck, err = r.simulateProtect(ctx, borrower); err != nil {
		return View{}, fmt.Errorf("protect check: %w", rpcerr.Safe(err))
	}
	return v, nil
}

// latestLiquidation is the newest of the liquidation calls (oldest first) with the stock's decimals filled, or nil.
func (r *Reader) latestLiquidation(ctx context.Context, list []Liquidation) (*Liquidation, error) {
	if len(list) == 0 {
		return nil, nil
	}
	l := list[len(list)-1]
	res, err := readReserve(ctx, r.eth, r.cfg.Spoke, l.CollateralReserveID)
	if err != nil {
		return nil, err
	}
	l.StockDecimals = res.Decimals
	return &l, nil
}

// fillStockDecimals reads each distinct stock reserve of the receipts once, for the decimals of the stock amounts.
func (r *Reader) fillStockDecimals(ctx context.Context, receipts []Receipt) error {
	decimals := map[int]uint8{}
	for i := range receipts {
		id := receipts[i].StockReserveID
		if _, ok := decimals[id]; !ok {
			res, err := readReserve(ctx, r.eth, r.cfg.Spoke, id)
			if err != nil {
				return err
			}
			decimals[id] = res.Decimals
		}
		receipts[i].StockDecimals = decimals[id]
	}
	return nil
}

// AccountFlags says whether the account has debt (hasLoan), or has no debt but still has stock supplied (hasCollateral).
// The two are never both true.
func AccountFlags(d AccountData) (hasLoan, hasCollateral bool) {
	hasLoan = d.BorrowCount.Sign() > 0
	return hasLoan, !hasLoan && d.ActiveCollateralCount.Sign() > 0
}

// ReadAccountData calls the spoke's getUserAccountData for one user.
func ReadAccountData(ctx context.Context, eth ethereum.ContractCaller, spoke, user common.Address) (AccountData, error) {
	input, err := SpokeABI.Pack("getUserAccountData", user)
	if err != nil {
		return AccountData{}, err
	}
	out, err := eth.CallContract(ctx, ethereum.CallMsg{To: &spoke, Data: input}, nil)
	if err != nil {
		return AccountData{}, rpcerr.Safe(err)
	}
	values, err := SpokeABI.Unpack("getUserAccountData", out)
	if err != nil {
		return AccountData{}, err
	}
	return *abi.ConvertType(values[0], new(AccountData)).(*AccountData), nil
}

// Receipts lists the guard's Receipt events for the borrower, from the deploy block, in bounded block ranges. It makes
// one log query per range: the rehearsal and the tests use it. The page never does; Read uses the log index.
func (r *Reader) Receipts(ctx context.Context, borrower common.Address) ([]Receipt, error) {
	decoder, err := newReceiptDecoder(r.cfg.GuardABI)
	if err != nil {
		return nil, err
	}
	head, err := r.eth.BlockNumber(ctx)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	var out []Receipt
	for from := r.cfg.DeployBlock; from <= head; from += ReceiptBlockRange {
		to := min(from+ReceiptBlockRange-1, head)
		logs, err := r.eth.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from),
			ToBlock:   new(big.Int).SetUint64(to),
			Addresses: []common.Address{r.cfg.Guard},
			Topics:    [][]common.Hash{{decoder.event.ID}, {common.BytesToHash(borrower.Bytes())}},
		})
		if err != nil {
			return nil, rpcerr.Safe(err)
		}
		for _, l := range logs {
			rc, err := decoder.decode(l)
			if err != nil {
				return nil, err
			}
			out = append(out, rc)
		}
	}
	return out, nil
}

func (r *Reader) simulateProtect(ctx context.Context, borrower common.Address) (ProtectCheck, error) {
	reason, err := SimulateProtect(ctx, r.eth, r.cfg, simulationCaller, borrower)
	if err != nil {
		return ProtectCheck{}, err
	}
	return ProtectCheck{WouldSucceed: reason == "", RevertReason: reason}, nil
}

// ProtectCalldata is the call data of protect(borrower, zeroTip, maxRepay) from the shared config's guard ABI: no
// zero-tip request, and the largest repay amount, so the size is the guard's own. The simulation and the send use it,
// so the call that was simulated is the call that is sent. The real keeper sizes maxRepay itself.
func ProtectCalldata(guardABI abi.ABI, borrower common.Address) ([]byte, error) {
	return guardABI.Pack("protect", borrower, false, LargestRepay)
}

// SimulateProtect runs protect(borrower, false, LargestRepay) as an eth_call from the given caller. It returns the decoded
// revert reason, or "" when the call would succeed. An error means the chain could not be read.
func SimulateProtect(ctx context.Context, eth ethereum.ContractCaller, cfg config.Config, from, borrower common.Address) (string, error) {
	if !cfg.GuardDeployed() {
		return "", ErrGuardNotDeployed
	}
	input, err := ProtectCalldata(cfg.GuardABI, borrower)
	if err != nil {
		return "", err
	}
	_, err = eth.CallContract(ctx, ethereum.CallMsg{From: from, To: &cfg.Guard, Data: input}, nil)
	if err == nil {
		return "", nil
	}
	if !isRevert(err) {
		return "", rpcerr.Safe(err)
	}
	return revertReason(cfg.GuardABI, err), nil
}

// revertReason decodes the revert data of an execution revert with our ABI. The reason text never comes from
// the node's message.
func revertReason(guardABI abi.ABI, err error) string {
	var dataErr rpc.DataError
	if !errors.As(err, &dataErr) {
		return "reverted without a reason"
	}
	hexData, _ := dataErr.ErrorData().(string)
	revertData, decodeErr := hexutil.Decode(hexData)
	if decodeErr != nil {
		return "reverted without a reason"
	}
	return DecodeRevert(guardABI, revertData)
}

// isRevert reports an execution revert: JSON-RPC error code 3, or a message that starts "execution reverted".
// Any other error is a failure to read the chain, not an answer from the guard.
func isRevert(err error) bool {
	var rpcErr rpc.Error
	if errors.As(err, &rpcErr) && rpcErr.ErrorCode() == 3 {
		return true
	}
	return strings.HasPrefix(err.Error(), "execution reverted")
}

// DecodeRevert turns guard revert data into "Name(arg=value, ...)". Health factor values are shown as decimals.
func DecodeRevert(guardABI abi.ABI, data []byte) string {
	if reason, err := abi.UnpackRevert(data); err == nil {
		return reason
	}
	if len(data) < 4 {
		return "reverted without a reason"
	}
	for _, e := range guardABI.Errors {
		if !bytesEqual(e.ID[:4], data[:4]) {
			continue
		}
		values, err := e.Inputs.Unpack(data[4:])
		if err != nil {
			break
		}
		args := make([]string, len(values))
		for i, v := range values {
			args[i] = e.Inputs[i].Name + "=" + formatArg(e.Inputs[i].Name, v)
		}
		return e.Name + "(" + strings.Join(args, ", ") + ")"
	}
	return "reverted with unknown error " + hexutil.Encode(data[:4])
}

func formatArg(name string, v any) string {
	switch x := v.(type) {
	case *big.Int:
		if name == "healthFactor" || name == "trigger" {
			return HealthFactorText(x)
		}
		return x.String()
	case common.Address:
		return x.Hex()
	default:
		return fmt.Sprint(x)
	}
}

// FormatHealthFactor shows a WAD health factor with two decimals, rounded down so the page never shows a safer value than the real one.
// NoDebtFrom is where a health factor means no debt: Aave reports a position with no debt as type(uint256).max, and no real loan
// comes near half of it (2^255).
var NoDebtFrom = new(big.Int).Lsh(big.NewInt(1), 255)

// NoDebtText is what people read for a position with no debt, never Aave's largest number.
const NoDebtText = "No debt"

// HealthFactorText is a health factor for people (logs, alerts, refusal text, rehearsal output): "No debt" at and above NoDebtFrom,
// else FormatHealthFactor. The server's JSON keeps FormatHealthFactor, the raw value; the page turns it into words.
func HealthFactorText(wad *big.Int) string {
	if wad.Cmp(NoDebtFrom) >= 0 {
		return NoDebtText
	}
	return FormatHealthFactor(wad)
}

func FormatHealthFactor(wad *big.Int) string {
	hundredths := new(big.Int).Div(wad, big.NewInt(1e16))
	whole, frac := new(big.Int).DivMod(hundredths, big.NewInt(100), new(big.Int))
	return fmt.Sprintf("%s.%02d", whole, frac.Int64())
}

func bytesEqual(a, b []byte) bool { return string(a) == string(b) }

func mustABI(s string) abi.ABI {
	a, err := abi.JSON(strings.NewReader(s))
	if err != nil {
		panic(err)
	}
	return a
}
