// Command rehearse is the chain side of the end-to-end rehearsal on the local Anvil fork. The page steps run in Playwright;
// this command stages loans, moves the price, warps time, makes a stranger's protect call and checks the recorded drill. Each
// subcommand prints one JSON object on standard output. RPC from TUTELA_RPC_URL (never printed); it refuses any node that is not Anvil.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"math/big"
	"os"
	"strings"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/common/hexutil"
	"github.com/ethereum/go-ethereum/crypto"
	"github.com/ethereum/go-ethereum/ethclient"
	"github.com/ethereum/go-ethereum/rpc"

	"tutela/backend/internal/config"
	"tutela/backend/internal/fork"
	"tutela/backend/internal/keeper"
	"tutela/backend/internal/keepertest"
	"tutela/backend/internal/loan"
	"tutela/backend/internal/redact"
	"tutela/backend/internal/rehearsal"
)

// nvdacReserve is the reserve id of the stock every staged loan holds.
const nvdacReserve = 5

// usdc on Base (6 decimals); the guard pays the tip in it.
var usdcToken = common.HexToAddress("0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913")

type env struct {
	ctx    context.Context
	client *rpc.Client
	eth    *ethclient.Client
	cfg    config.Config
	root   string
	out    *json.Encoder
}

func main() {
	if len(os.Args) < 2 {
		log.Fatal("usage: rehearse <init|stage|fall|warp|snap|account|stranger|receipts|freeze|check-drill> [flags]")
	}
	rpcURL, err := config.RPCURL()
	if err != nil {
		log.Fatal(err)
	}
	log.SetOutput(redact.EnvWriter(os.Stderr))
	cfg, err := config.Load(config.Root())
	if err != nil {
		log.Fatalf("config: %v", err)
	}
	ctx := context.Background()
	client, err := rpc.DialContext(ctx, rpcURL)
	if err != nil {
		log.Fatal("rpc dial failed")
	}
	defer client.Close()
	if err := loan.RequireGuard(ctx, ethclient.NewClient(client), cfg); err != nil {
		log.Fatal(err)
	}
	if err := fork.RequireAnvil(ctx, client); err != nil {
		log.Fatal(err)
	}
	e := &env{ctx: ctx, client: client, eth: ethclient.NewClient(client), cfg: cfg, root: config.Root(), out: json.NewEncoder(redact.EnvWriter(os.Stdout))}
	args := os.Args[2:]
	switch os.Args[1] {
	case "init":
		err = e.initMarket(args)
	case "stage":
		err = e.stage(args)
	case "fall":
		err = e.fall(args)
	case "warp":
		err = e.warp(args)
	case "snap":
		err = e.snap(args)
	case "account":
		err = e.account(args)
	case "stranger":
		err = e.stranger(args)
	case "receipts":
		err = e.receipts(args)
	case "simulate":
		err = e.simulate(args)
	case "rule-off":
		err = e.ruleOff(args)
	case "liquidate":
		err = e.liquidate(args)
	case "freeze":
		err = e.freeze(args)
	case "snapshot":
		err = e.snapshot()
	case "revert":
		err = e.revert(args)
	case "check-drill":
		err = e.checkDrill(args)
	default:
		err = fmt.Errorf("unknown subcommand %q", os.Args[1])
	}
	if err != nil {
		log.Fatal(err)
	}
}

func (e *env) market() (*keepertest.Market, error) {
	return keepertest.NewMarket(e.ctx, e.client, e.cfg, e.root, nvdacReserve)
}

func (e *env) usdcPrice(m *keepertest.Market) (*big.Int, error) {
	return m.OraclePriceOf(e.ctx, loan.USDCReserve)
}

// initMarket puts the stock's pool at its oracle price, lets the 60 s TWAP and the fee settle, and clears the code of the
// named page-wallet accounts (every Anvil dev account carries a delegation on Base that would refuse Aave's signature check).
func (e *env) initMarket(args []string) error {
	fs := flag.NewFlagSet("init", flag.ExitOnError)
	clear := fs.String("clear-code", "", "comma separated accounts whose code is cleared")
	_ = fs.Parse(args)
	m, err := e.market()
	if err != nil {
		return err
	}
	usdc, err := e.usdcPrice(m)
	if err != nil {
		return err
	}
	oracle, pool, err := e.prices()
	if err != nil {
		return err
	}
	if poolUnderOracle(pool, oracle, usdc) {
		// The pool trades under the oracle (at a recent block the stock has moved and the pool has not followed): the oracle goes
		// to the pool. Moving the pool up would need USDC the helper does not hold.
		if err := m.SetOracle(e.ctx, oracleAtPool(pool, usdc), 0); err != nil {
			return err
		}
	} else if err := m.PoolAtOracle(e.ctx, usdc); err != nil {
		return err
	}
	if err := m.Warp(e.ctx, 150); err != nil {
		return err
	}
	for _, a := range strings.Split(*clear, ",") {
		if a = strings.TrimSpace(a); a == "" {
			continue
		}
		if !common.IsHexAddress(a) {
			return fmt.Errorf("%q is not an address", a)
		}
		if err := e.client.CallContext(e.ctx, nil, "anvil_setCode", common.HexToAddress(a), "0x"); err != nil {
			return errors.New("clear code failed")
		}
	}
	return e.printSnap(common.Address{})
}

func (e *env) stage(args []string) error {
	fs := flag.NewFlagSet("stage", flag.ExitOnError)
	borrowerFlag := fs.String("borrower", "", "address to stage")
	hfFlag := fs.String("hf", "1.105", "health factor to stage, as a decimal")
	collateralFlag := fs.String("collateral", "", "NVDAc units (8 decimals); default 10 NVDAc")
	arm := fs.Bool("arm", false, "turn the guard on with the page's default rule and no signature")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrowerFlag) {
		return errors.New("borrower is not an address")
	}
	hf, err := wad(*hfFlag)
	if err != nil {
		return err
	}
	units := (*big.Int)(nil)
	if *collateralFlag != "" {
		var ok bool
		if units, ok = new(big.Int).SetString(*collateralFlag, 10); !ok || units.Sign() <= 0 {
			return errors.New("collateral is not a positive whole number")
		}
	}
	borrower := common.HexToAddress(*borrowerFlag)
	if units == nil {
		_, err = fork.StageLoan(e.ctx, e.client, e.root, e.cfg, borrower, hf)
	} else {
		_, err = fork.StageLoanWith(e.ctx, e.client, e.root, e.cfg, borrower, hf, units)
	}
	if err != nil {
		return fmt.Errorf("stage: %w", err)
	}
	if *arm {
		if err := fork.ArmGuard(e.ctx, e.client, e.cfg, borrower, fork.ArmedTrigger, fork.ArmedTarget, fork.ArmedAllowance); err != nil {
			return fmt.Errorf("arm: %w", err)
		}
	}
	return e.printSnap(borrower)
}

// fall moves the oracle and the pool down by bps together (the pool in steps of at most 3%), then lets 5 s pass.
func (e *env) fall(args []string) error {
	fs := flag.NewFlagSet("fall", flag.ExitOnError)
	bps := fs.Int64("bps", 0, "fall in basis points")
	borrower := fs.String("borrower", "", "loan to report")
	_ = fs.Parse(args)
	if *bps <= 0 || *bps >= 10_000 {
		return errors.New("bps must be from 1 to 9999")
	}
	m, err := e.market()
	if err != nil {
		return err
	}
	usdc, err := e.usdcPrice(m)
	if err != nil {
		return err
	}
	p, err := m.OraclePrice(e.ctx)
	if err != nil {
		return err
	}
	p.Mul(p, big.NewInt(10_000-*bps)).Div(p, big.NewInt(10_000))
	if err := m.SetOracle(e.ctx, p, 0); err != nil {
		return err
	}
	if err := m.MovePool(e.ctx, new(big.Int).Div(new(big.Int).Mul(p, big.NewInt(1e18)), usdc)); err != nil {
		return err
	}
	if err := m.Warp(e.ctx, 5); err != nil {
		return err
	}
	return e.printSnap(optAddr(*borrower))
}

// warp moves chain time on by the seconds and mines one block. The oracle feed is kept as old as it was: the price stays, and
// its last update time moves to the new head, as a feed that keeps reporting would.
func (e *env) warp(args []string) error {
	fs := flag.NewFlagSet("warp", flag.ExitOnError)
	seconds := fs.Int64("seconds", 0, "seconds")
	borrower := fs.String("borrower", "", "loan to report")
	_ = fs.Parse(args)
	if *seconds < 1 {
		return errors.New("seconds must be positive")
	}
	m, err := e.market()
	if err != nil {
		return err
	}
	if err := m.Warp(e.ctx, *seconds); err != nil {
		return err
	}
	// The feed reports its price again at the new time, so the price is fresh (a real feed updates on its heartbeat).
	if err := m.SetOracleKeepPrice(e.ctx, 0); err != nil {
		return err
	}
	return e.printSnap(optAddr(*borrower))
}

func optAddr(s string) common.Address {
	if common.IsHexAddress(s) {
		return common.HexToAddress(s)
	}
	return common.Address{}
}

// ---- reads ----

var readABI = func() abi.ABI {
	a, err := abi.JSON(strings.NewReader(`[
 {"type":"function","name":"ORACLE","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"getReservePrice","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"pool","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"slot0","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint160"},{"name":"","type":"int24"},{"name":"","type":"uint16"},{"name":"","type":"uint16"},{"name":"","type":"uint16"},{"name":"","type":"bool"}]},
 {"type":"function","name":"balanceOf","stateMutability":"view","inputs":[{"name":"a","type":"address"}],"outputs":[{"name":"","type":"uint256"}]}]`))
	if err != nil {
		panic(err)
	}
	return a
}()

func (e *env) call(to common.Address, method string, args ...any) ([]any, error) {
	in, err := readABI.Pack(method, args...)
	if err != nil {
		return nil, err
	}
	out, err := e.eth.CallContract(e.ctx, ethereum.CallMsg{To: &to, Data: in}, nil)
	if err != nil {
		return nil, fmt.Errorf("%s: read failed", method)
	}
	return readABI.Unpack(method, out)
}

// prices reads the stock's Aave oracle price (8 decimals) and the pool price (USDC per whole stock, 18 decimals).
func (e *env) prices() (oracle, pool *big.Int, err error) {
	o, err := e.call(e.cfg.Spoke, "ORACLE")
	if err != nil {
		return nil, nil, err
	}
	p, err := e.call(o[0].(common.Address), "getReservePrice", big.NewInt(nvdacReserve))
	if err != nil {
		return nil, nil, err
	}
	pa, err := e.call(e.cfg.Guard, "pool", big.NewInt(nvdacReserve))
	if err != nil {
		return nil, nil, err
	}
	s, err := e.call(pa[0].(common.Address), "slot0")
	if err != nil {
		return nil, nil, err
	}
	sqrt := s[0].(*big.Int)
	num := new(big.Int).Lsh(big.NewInt(1), 192)
	num.Mul(num, new(big.Int).Exp(big.NewInt(10), big.NewInt(20), nil))
	return p[0].(*big.Int), num.Div(num, new(big.Int).Mul(sqrt, sqrt)), nil
}

type snapshot struct {
	Block        uint64 `json:"block"`
	Time         uint64 `json:"time"`
	OraclePrice  string `json:"oraclePrice"`
	PoolPrice    string `json:"poolPrice"`
	Borrower     string `json:"borrower,omitempty"`
	HealthFactor string `json:"healthFactor,omitempty"`
	BorrowCount  string `json:"borrowCount,omitempty"`
}

func (e *env) printSnap(borrower common.Address) error {
	var head struct {
		Number hexutil.Uint64 `json:"number"`
		Time   hexutil.Uint64 `json:"timestamp"`
	}
	if err := e.client.CallContext(e.ctx, &head, "eth_getBlockByNumber", "latest", false); err != nil {
		return errors.New("read head failed")
	}
	o, p, err := e.prices()
	if err != nil {
		return err
	}
	s := snapshot{Block: uint64(head.Number), Time: uint64(head.Time), OraclePrice: o.String(), PoolPrice: p.String()}
	if borrower != (common.Address{}) {
		d, err := loan.ReadAccountData(e.ctx, e.eth, e.cfg.Spoke, borrower)
		if err != nil {
			return err
		}
		s.Borrower, s.HealthFactor, s.BorrowCount = borrower.Hex(), d.HealthFactor.String(), d.BorrowCount.String()
	}
	return e.out.Encode(s)
}

func (e *env) snap(args []string) error {
	fs := flag.NewFlagSet("snap", flag.ExitOnError)
	borrower := fs.String("borrower", "", "loan to report")
	_ = fs.Parse(args)
	return e.printSnap(optAddr(*borrower))
}

func (e *env) account(args []string) error {
	fs := flag.NewFlagSet("account", flag.ExitOnError)
	borrower := fs.String("borrower", "", "loan to report")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrower) {
		return errors.New("borrower is not an address")
	}
	d, err := loan.ReadAccountData(e.ctx, e.eth, e.cfg.Spoke, common.HexToAddress(*borrower))
	if err != nil {
		return err
	}
	return e.out.Encode(map[string]string{
		"healthFactor": d.HealthFactor.String(), "borrowCount": d.BorrowCount.String(),
		"totalDebtValueRay": d.TotalDebtValueRay.String(), "totalCollateralValue": d.TotalCollateralValue.String(),
		"activeCollateralCount": d.ActiveCollateralCount.String(),
	})
}

// ruleOff switches a staged loan's rule off the way the seam 2 tests do (a storage write, fork only), so a loan that has done
// its part in the rehearsal is not protected again by the keeper's later runs.
func (e *env) ruleOff(args []string) error {
	fs := flag.NewFlagSet("rule-off", flag.ExitOnError)
	borrower := fs.String("borrower", "", "loan")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrower) {
		return errors.New("borrower is not an address")
	}
	if err := fork.SetRuleActive(e.ctx, e.client, e.cfg, common.HexToAddress(*borrower), false); err != nil {
		return err
	}
	return e.out.Encode(map[string]string{"ruleOff": common.HexToAddress(*borrower).Hex()})
}

// stockReserveID is the guarded stock's reserve in the spoke (NVDAc), as the guard's own fork tests use it.
const stockReserveID = 5

// freeze sets the guarded stock's reserve to frozen through the spoke's real config setter (fork only). Aave then takes no new
// supply of the stock, so a protect sends the unsold rest to the borrower's wallet.
func (e *env) freeze(args []string) error {
	fs := flag.NewFlagSet("freeze", flag.ExitOnError)
	reserve := fs.Int64("reserve", stockReserveID, "reserve id to freeze")
	_ = fs.Parse(args)
	if err := fork.FreezeReserve(e.ctx, e.client, e.cfg, big.NewInt(*reserve)); err != nil {
		return err
	}
	return e.out.Encode(map[string]any{"frozen": true, "reserve": *reserve})
}

// simulate runs protect on the loan as a call from a stranger (eth_call, nothing is sent) and prints the guard's refusal, or "".
func (e *env) simulate(args []string) error {
	fs := flag.NewFlagSet("simulate", flag.ExitOnError)
	borrower := fs.String("borrower", "", "loan")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrower) {
		return errors.New("borrower is not an address")
	}
	reason, err := loan.SimulateProtect(e.ctx, e.eth, e.cfg, loan.SimulationCaller(), common.HexToAddress(*borrower))
	if err != nil {
		return err
	}
	return e.out.Encode(map[string]string{"revertReason": reason})
}

// ---- receipts ----

type receiptOut struct {
	TxHash      string                  `json:"txHash"`
	BlockNumber uint64                  `json:"blockNumber"`
	Fields      rehearsal.ReceiptFields `json:"fields"`
}

func fieldsOf(r loan.Receipt) rehearsal.ReceiptFields {
	return rehearsal.ReceiptFields{
		Borrower: r.Borrower.Hex(), Caller: r.Caller.Hex(), Stock: fmt.Sprint(r.StockReserveID),
		Repay: r.Repay.String(), StockWithdrawn: r.StockWithdrawn.String(), StockSold: r.StockSold.String(),
		StockResupplied: r.StockResupplied.String(), UsdcReceived: r.UsdcReceived.String(), OraclePrice: r.OraclePrice.String(),
		TwapPrice: r.TwapPrice.String(), FloorPrice: r.FloorPrice.String(), Fee: r.Fee.String(), Tip: r.Tip.String(),
		HealthFactorBefore: r.HealthFactorBefore.String(), HealthFactorAfter: r.HealthFactor.String(),
	}
}

func (e *env) receiptList(borrower common.Address) ([]receiptOut, error) {
	rs, err := loan.NewReader(e.client, e.cfg).Receipts(e.ctx, borrower)
	if err != nil {
		return nil, err
	}
	out := []receiptOut{}
	for _, r := range rs {
		out = append(out, receiptOut{TxHash: r.TxHash.Hex(), BlockNumber: r.BlockNumber, Fields: fieldsOf(r)})
	}
	return out, nil
}

func (e *env) receipts(args []string) error {
	fs := flag.NewFlagSet("receipts", flag.ExitOnError)
	borrower := fs.String("borrower", "", "loan")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrower) {
		return errors.New("borrower is not an address")
	}
	list, err := e.receiptList(common.HexToAddress(*borrower))
	if err != nil {
		return err
	}
	return e.out.Encode(list)
}

// stranger calls protect on the loan from a fresh random address that has no part in Tutela and shows it earned the tip.
func (e *env) stranger(args []string) error {
	fs := flag.NewFlagSet("stranger", flag.ExitOnError)
	borrowerFlag := fs.String("borrower", "", "loan under its trigger")
	_ = fs.Parse(args)
	if !common.IsHexAddress(*borrowerFlag) {
		return errors.New("borrower is not an address")
	}
	borrower := common.HexToAddress(*borrowerFlag)
	k, err := crypto.GenerateKey()
	if err != nil {
		return err
	}
	who := crypto.PubkeyToAddress(k.PublicKey) // the key is dropped at once: the account is impersonated on the fork
	if err := fork.FundAccount(e.ctx, e.client, e.cfg, who); err != nil {
		return err
	}
	if err := e.client.CallContext(e.ctx, nil, "anvil_impersonateAccount", who); err != nil {
		return errors.New("impersonate failed")
	}
	before, err := e.usdcBalance(who)
	if err != nil {
		return err
	}
	data, err := loan.ProtectCalldata(e.cfg.GuardABI, borrower)
	if err != nil {
		return err
	}
	// A first swap on a cold fork can take a while: the wait is long.
	hash, err := fork.SendWait(e.ctx, e.client, who, e.cfg.Guard, data, fork.Wait{Interval: 200 * time.Millisecond, Cap: 5 * time.Minute})
	if err != nil {
		return fmt.Errorf("the stranger's protect: %w", err)
	}
	after, err := e.usdcBalance(who)
	if err != nil {
		return err
	}
	list, err := e.receiptList(borrower)
	if err != nil {
		return err
	}
	for _, r := range list {
		if strings.EqualFold(r.TxHash, hash.Hex()) {
			return e.out.Encode(map[string]any{
				"txHash": hash.Hex(), "blockNumber": r.BlockNumber, "stranger": who.Hex(), "receipt": r.Fields,
				"strangerUsdcBefore": before.String(), "strangerUsdcAfter": after.String(),
			})
		}
	}
	return fmt.Errorf("no Receipt event for %s", hash.Hex())
}

func (e *env) usdcBalance(who common.Address) (*big.Int, error) {
	out, err := e.call(usdcToken, "balanceOf", who)
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

// checkDrill ties the recorded file to the run that made it: it is a valid drill, its protect is the chain's Receipt event for the
// same hash and block with every field equal, its health factors agree, the calldata of the transaction ends with the Builder
// Code, and the fork block is the pinned one.
func (e *env) checkDrill(args []string) error {
	fs := flag.NewFlagSet("check-drill", flag.ExitOnError)
	file := fs.String("file", "", "drill file")
	_ = fs.Parse(args)
	d, err := rehearsal.Load(*file)
	if err != nil {
		return err
	}
	if err := d.Validate(); err != nil {
		return err
	}
	if d.PinnedBlock != e.cfg.ForkBlock {
		return fmt.Errorf("the drill says fork block %d, the config pins %d", d.PinnedBlock, e.cfg.ForkBlock)
	}
	if !strings.EqualFold(d.Guard, e.cfg.Guard.Hex()) {
		return errors.New("the drill's guard is not the deployed guard")
	}
	list, err := e.receiptList(common.HexToAddress(d.Borrower))
	if err != nil {
		return err
	}
	var found *receiptOut
	for i := range list {
		if strings.EqualFold(list[i].TxHash, d.Protect.TxHash) {
			found = &list[i]
		}
	}
	if found == nil {
		return fmt.Errorf("the chain has no Receipt event for %s", d.Protect.TxHash)
	}
	if err := d.CompareReceipt(found.TxHash, found.BlockNumber, found.Fields); err != nil {
		return err
	}
	if err := d.CompareSteps(); err != nil {
		return err
	}
	tx, _, err := e.eth.TransactionByHash(e.ctx, common.HexToHash(d.Protect.TxHash))
	if err != nil {
		return errors.New("the chain has no such transaction")
	}
	suffix, err := keeper.BuilderCodeSuffix(e.cfg.BuilderCode.Value)
	if err != nil {
		return err
	}
	if !strings.HasSuffix(strings.ToLower(common.Bytes2Hex(tx.Data())), strings.ToLower(common.Bytes2Hex(suffix))) {
		return errors.New("the protect calldata does not end with the Builder Code")
	}
	return e.out.Encode(map[string]any{"drill": "matches the chain", "txHash": d.Protect.TxHash, "block": found.BlockNumber})
}

// wad turns a decimal such as "1.30" into 1.30e18.
func wad(s string) (*big.Int, error) {
	r, ok := new(big.Rat).SetString(s)
	if !ok || r.Sign() <= 0 {
		return nil, fmt.Errorf("%q is not a positive decimal", s)
	}
	r.Mul(r, new(big.Rat).SetInt(new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil)))
	return new(big.Int).Quo(r.Num(), r.Denom()), nil
}

// oracleAtPool is the stock's oracle price (8 decimals) for a pool price (USDC per whole stock, 18 decimals) and the USDC price (8 decimals).
func oracleAtPool(pool, usdc *big.Int) *big.Int {
	v := new(big.Int).Mul(pool, usdc)
	return v.Div(v, new(big.Int).Exp(big.NewInt(10), big.NewInt(18), nil))
}

// poolUnderOracle says whether the pool price is lower than the oracle's.
func poolUnderOracle(pool, oracle, usdc *big.Int) bool {
	return oracleAtPool(pool, usdc).Cmp(oracle) < 0
}
