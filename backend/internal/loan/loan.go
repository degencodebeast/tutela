// Package loan reads one loan from the Aave spoke and the guard: health factor, receipts, and whether
// protect would succeed now.
package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"strings"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/rpcerr"
)

// receiptBlockRange bounds each log query; receipts are never read in one query from the deploy block.
const receiptBlockRange = 10_000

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
	HasLoan      bool
	HealthFactor *big.Int // WAD; nil when the address has no loan
	Receipts     []Receipt
	ProtectCheck ProtectCheck
}

// Receipt is one Receipt event of the guard. HealthFactor is the health factor after the protect (Aave's, after the
// unsold stock went back). The other fields of the event stay with the receipt screen.
type Receipt struct {
	TxHash       common.Hash
	BlockNumber  uint64
	Caller       common.Address
	HealthFactor *big.Int
}

// ProtectCheck is the result of a simulated protect call for the loan.
type ProtectCheck struct {
	WouldSucceed bool
	RevertReason string
}

type Reader struct {
	eth *ethclient.Client
	cfg config.Config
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

// SimulationCaller is the sender of the page's protect check. The guard pays the tip to its caller, and USDC refuses
// a transfer to the zero address, so a call from the zero address would fail for a loan that can be protected.
var SimulationCaller = common.HexToAddress("0x000000000000000000000000000000000000dEaD")

// ErrGuardNotDeployed means the config names no guard. No guard read runs, and no call goes to the zero address.
var ErrGuardNotDeployed = errors.New("guard not deployed yet")

func (r *Reader) Read(ctx context.Context, borrower common.Address) (View, error) {
	if !r.cfg.GuardDeployed() {
		return View{}, ErrGuardNotDeployed
	}
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return View{}, fmt.Errorf("spoke read: %w", rpcerr.Safe(err))
	}
	v := View{HasLoan: data.BorrowCount.Sign() > 0}
	if v.HasLoan {
		v.HealthFactor = data.HealthFactor
	}
	if v.Receipts, err = r.Receipts(ctx, borrower); err != nil {
		return View{}, fmt.Errorf("receipts: %w", rpcerr.Safe(err))
	}
	if v.ProtectCheck, err = r.simulateProtect(ctx, borrower); err != nil {
		return View{}, fmt.Errorf("protect check: %w", rpcerr.Safe(err))
	}
	return v, nil
}

// ReadAccountData calls the spoke's getUserAccountData for one user.
func ReadAccountData(ctx context.Context, eth *ethclient.Client, spoke, user common.Address) (AccountData, error) {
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

// Receipts lists the guard's Receipt events for the borrower, from the deploy block, in bounded block ranges.
func (r *Reader) Receipts(ctx context.Context, borrower common.Address) ([]Receipt, error) {
	event, ok := r.cfg.GuardABI.Events["Receipt"]
	if !ok {
		return nil, errors.New("the guard ABI has no Receipt event")
	}
	hfAfter := -1
	for i, in := range event.Inputs.NonIndexed() {
		if in.Name == "healthFactorAfter" {
			hfAfter = i
		}
	}
	if hfAfter < 0 {
		return nil, errors.New("the Receipt event has no healthFactorAfter")
	}
	head, err := r.eth.BlockNumber(ctx)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	var out []Receipt
	for from := r.cfg.DeployBlock; from <= head; from += receiptBlockRange {
		to := min(from+receiptBlockRange-1, head)
		logs, err := r.eth.FilterLogs(ctx, ethereum.FilterQuery{
			FromBlock: new(big.Int).SetUint64(from),
			ToBlock:   new(big.Int).SetUint64(to),
			Addresses: []common.Address{r.cfg.Guard},
			Topics:    [][]common.Hash{{event.ID}, {common.BytesToHash(borrower.Bytes())}},
		})
		if err != nil {
			return nil, rpcerr.Safe(err)
		}
		for _, l := range logs {
			// Topics: event id, borrower, stock, caller (the indexed fields in the event's order).
			if len(l.Topics) != 4 {
				return nil, fmt.Errorf("receipt log has %d topics, want 4", len(l.Topics))
			}
			values, err := event.Inputs.NonIndexed().Unpack(l.Data)
			if err != nil {
				return nil, err
			}
			out = append(out, Receipt{
				TxHash:       l.TxHash,
				BlockNumber:  l.BlockNumber,
				Caller:       common.BytesToAddress(l.Topics[3].Bytes()),
				HealthFactor: values[hfAfter].(*big.Int),
			})
		}
	}
	return out, nil
}

func (r *Reader) simulateProtect(ctx context.Context, borrower common.Address) (ProtectCheck, error) {
	reason, err := SimulateProtect(ctx, r.eth, r.cfg, SimulationCaller, borrower)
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
func SimulateProtect(ctx context.Context, eth *ethclient.Client, cfg config.Config, from, borrower common.Address) (string, error) {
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
			return FormatHealthFactor(x)
		}
		return x.String()
	case common.Address:
		return x.Hex()
	default:
		return fmt.Sprint(x)
	}
}

// FormatHealthFactor shows a WAD health factor with two decimals, rounded down so the page never shows a safer value than the real one.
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
