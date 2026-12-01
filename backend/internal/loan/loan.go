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

// Receipt is one stub receipt event of the guard.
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
	eth    *ethclient.Client
	cfg    config.Config
	rpcURL string // scrubbed from every error; empty when the client was made elsewhere
}

func NewReader(client *rpc.Client, cfg config.Config) *Reader {
	return &Reader{eth: ethclient.NewClient(client), cfg: cfg}
}

// Dial makes a reader for an RPC address that may carry a provider key. Errors from this reader never
// contain the address.
func Dial(ctx context.Context, rpcURL string, cfg config.Config) (*Reader, error) {
	client, err := rpc.DialContext(ctx, rpcURL)
	if err != nil {
		return nil, errors.New("rpc dial failed")
	}
	r := NewReader(client, cfg)
	r.rpcURL = rpcURL
	return r, nil
}

func (r *Reader) Read(ctx context.Context, borrower common.Address) (View, error) {
	data, err := ReadAccountData(ctx, r.eth, r.cfg.Spoke, borrower)
	if err != nil {
		return View{}, r.scrub(fmt.Errorf("spoke read: %w", err))
	}
	v := View{HasLoan: data.BorrowCount.Sign() > 0}
	if v.HasLoan {
		v.HealthFactor = data.HealthFactor
	}
	if v.Receipts, err = r.receipts(ctx, borrower); err != nil {
		return View{}, r.scrub(fmt.Errorf("receipts: %w", err))
	}
	if v.ProtectCheck, err = r.simulateProtect(ctx, borrower); err != nil {
		return View{}, r.scrub(fmt.Errorf("protect check: %w", err))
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
		return AccountData{}, err
	}
	values, err := SpokeABI.Unpack("getUserAccountData", out)
	if err != nil {
		return AccountData{}, err
	}
	return *abi.ConvertType(values[0], new(AccountData)).(*AccountData), nil
}

func (r *Reader) receipts(ctx context.Context, borrower common.Address) ([]Receipt, error) {
	event := r.cfg.GuardABI.Events["StubReceipt"]
	head, err := r.eth.BlockNumber(ctx)
	if err != nil {
		return nil, err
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
			return nil, err
		}
		for _, l := range logs {
			values, err := event.Inputs.NonIndexed().Unpack(l.Data)
			if err != nil {
				return nil, err
			}
			out = append(out, Receipt{
				TxHash:       l.TxHash,
				BlockNumber:  l.BlockNumber,
				Caller:       common.BytesToAddress(l.Topics[2].Bytes()),
				HealthFactor: values[0].(*big.Int),
			})
		}
	}
	return out, nil
}

func (r *Reader) simulateProtect(ctx context.Context, borrower common.Address) (ProtectCheck, error) {
	reason, err := SimulateProtect(ctx, r.eth, r.cfg, common.Address{}, borrower)
	if err != nil {
		return ProtectCheck{}, err
	}
	return ProtectCheck{WouldSucceed: reason == "", RevertReason: reason}, nil
}

// SimulateProtect runs protect(borrower, false) as an eth_call from the given caller. It returns the decoded
// revert reason, or "" when the call would succeed. An error means the chain could not be read.
func SimulateProtect(ctx context.Context, eth *ethclient.Client, cfg config.Config, from, borrower common.Address) (string, error) {
	input, err := cfg.GuardABI.Pack("protect", borrower, false)
	if err != nil {
		return "", err
	}
	_, err = eth.CallContract(ctx, ethereum.CallMsg{From: from, To: &cfg.Guard, Data: input}, nil)
	if err == nil {
		return "", nil
	}
	var dataErr rpc.DataError
	if !errors.As(err, &dataErr) {
		return "", err
	}
	hexData, _ := dataErr.ErrorData().(string)
	revertData, decodeErr := hexutil.Decode(hexData)
	if decodeErr != nil {
		return "reverted without a reason", nil
	}
	return DecodeRevert(cfg.GuardABI, revertData), nil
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

// FormatHealthFactor shows a WAD health factor with two decimals, rounded half up.
func FormatHealthFactor(wad *big.Int) string {
	hundredths := new(big.Int).Add(wad, big.NewInt(5e15))
	hundredths.Div(hundredths, big.NewInt(1e16))
	whole, frac := new(big.Int).DivMod(hundredths, big.NewInt(100), new(big.Int))
	return fmt.Sprintf("%s.%02d", whole, frac.Int64())
}

func (r *Reader) scrub(err error) error {
	if r.rpcURL == "" {
		return err
	}
	return errors.New(strings.ReplaceAll(err.Error(), r.rpcURL, "[rpc]"))
}

func bytesEqual(a, b []byte) bool { return string(a) == string(b) }

func mustABI(s string) abi.ABI {
	a, err := abi.JSON(strings.NewReader(s))
	if err != nil {
		panic(err)
	}
	return a
}
