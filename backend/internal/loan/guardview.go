package loan

import (
	"context"
	"errors"
	"fmt"
	"math/big"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/ethereum/go-ethereum"
	"github.com/ethereum/go-ethereum/accounts/abi"
	"github.com/ethereum/go-ethereum/common"
	"github.com/ethereum/go-ethereum/core/types"

	"tutela/backend/internal/rpcerr"
)

// maxFeedAge is the guard's freshness limit for a stock feed (spec 4.5): at exactly 25 hours it still passes.
const maxFeedAge = 25 * time.Hour

const guardReadABIJSON = `[
 {"type":"function","name":"isPositionManager","stateMutability":"view","inputs":[{"name":"user","type":"address"},{"name":"positionManager","type":"address"}],"outputs":[{"name":"","type":"bool"}]},
 {"type":"function","name":"getReserveConfig","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],
  "outputs":[{"name":"","type":"tuple","components":[
   {"name":"collateralRisk","type":"uint24"},{"name":"paused","type":"bool"},{"name":"frozen","type":"bool"},
   {"name":"borrowable","type":"bool"},{"name":"receiveSharesEnabled","type":"bool"}]}]},
 {"type":"function","name":"withdrawAllowance","stateMutability":"view","inputs":[{"name":"spoke","type":"address"},{"name":"reserveId","type":"uint256"},{"name":"owner","type":"address"},{"name":"spender","type":"address"}],"outputs":[{"name":"","type":"uint256"}]},
 {"type":"function","name":"fee","stateMutability":"view","inputs":[],"outputs":[{"name":"","type":"uint24"}]},
 {"type":"function","name":"getReserveSource","stateMutability":"view","inputs":[{"name":"reserveId","type":"uint256"}],"outputs":[{"name":"","type":"address"}]},
 {"type":"function","name":"latestRoundData","stateMutability":"view","inputs":[],"outputs":[
   {"name":"roundId","type":"uint80"},{"name":"answer","type":"int256"},{"name":"startedAt","type":"uint256"},
   {"name":"updatedAt","type":"uint256"},{"name":"answeredInRound","type":"uint80"}]}]`

var guardReadABI = mustABI(guardReadABIJSON)

// Rule is the borrower's rule on the guard. Trigger and target are health factors with 18 decimals.
type Rule struct {
	Trigger      *big.Int
	Target       *big.Int
	GuardedStock int
	Active       bool
}

// StockHolding is one stock the borrower has supplied to the spoke.
type StockHolding struct {
	ReserveID int
	Symbol    string
	Decimals  uint8
	Supplied  *big.Int
	// Underlying is the token address; supply and withdraw use it.
	Underlying common.Address
}

// GuardLimits are the guard's constants, read from the contract so the page never types them. Trigger,
// target and gap are health factors with 18 decimals; the rest are as the contract names them.
type GuardLimits struct {
	MinTrigger   *big.Int
	MaxTrigger   *big.Int
	MinTargetGap *big.Int
	MaxTarget    *big.Int
	MinRepay     *big.Int
	FeeBps       *big.Int
	TipMaxBps    *big.Int
	BandBps      *big.Int
}

// Slice is the part the minimum slice needs.
func (l GuardLimits) Slice() SliceLimits {
	return SliceLimits{MinRepay: l.MinRepay, FeeBps: l.FeeBps, TipMaxBps: l.TipMaxBps, BandBps: l.BandBps}
}

func readLimits(ctx context.Context, eth ethereum.ContractCaller, a abi.ABI, guard common.Address) (GuardLimits, error) {
	var l GuardLimits
	reads := []struct {
		name string
		dst  **big.Int
	}{
		{"MIN_TRIGGER", &l.MinTrigger}, {"MAX_TRIGGER", &l.MaxTrigger}, {"MIN_TARGET_ABOVE_TRIGGER", &l.MinTargetGap},
		{"MAX_TARGET", &l.MaxTarget}, {"MIN_REPAY", &l.MinRepay}, {"FEE_BPS", &l.FeeBps}, {"TIP_MAX_BPS", &l.TipMaxBps},
		{"BAND_CEILING_BPS", &l.BandBps},
	}
	fns := make([]func() error, len(reads))
	for i, rd := range reads {
		fns[i] = func() error {
			v, err := readUint(ctx, eth, a, guard, rd.name)
			if err != nil {
				return err
			}
			*rd.dst = v
			return nil
		}
	}
	if err := parallel(fns...); err != nil {
		return GuardLimits{}, err
	}
	return l, nil
}

// parallel runs the functions at the same time and returns the error of the first one, in the order given, that failed. The reads of one guard read that do not
// depend on each other run together, so a batching layer in front of the node (package nodeguard) can send them as one call.
func parallel(fns ...func() error) error {
	errs := make([]error, len(fns))
	var wg sync.WaitGroup
	for i, fn := range fns {
		wg.Add(1)
		go func() {
			defer wg.Done()
			errs[i] = fn()
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return err
		}
	}
	return nil
}

// GuardView is what the loan page shows about the guard for one address.
type GuardView struct {
	// Block is the block every call of this read asked at: the position and the guard's state are from that one block.
	Block        uint64
	HasLoan      bool
	HealthFactor *big.Int
	DebtUnits    *big.Int // USDC units
	Rule         Rule
	Giver, Taker common.Address
	Limits       GuardLimits
	// UsdcToken is the USDC token address; repay approves it to the spoke.
	UsdcToken     common.Address
	GiverApproved bool
	TakerApproved bool
	// Stock figures describe the guarded stock when a rule exists, otherwise they are zero.
	AllowanceLeft *big.Int
	Supplied      *big.Int
	MinSlice      *big.Int
	Holdings      []StockHolding
	// StockIsOnlyCollateral is true when the loan has exactly one collateral (the spoke counts one active collateral) and it is a stock with a supplied amount: the
	// loan's whole collateral is that one stock. It comes from the account data and the holdings the guard read already makes.
	StockIsOnlyCollateral bool
	Status                StatusResult
	// StuckReason is the guard's own refusal while the health factor is under the trigger, or "".
	StuckReason string
	// CannotAct is what a loan-under-1 refusal needs ("allowance", "stock", "cap" or "waits"; "" for any other refusal).
	// ReadPageGuard also sets, at any health factor and with any status, "stockOff" (the guarded stock is turned off) or
	// "stockCapped" (capped under the smallest repay: only a repay within the cap that reaches the target, or pays the
	// whole debt, still goes through).
	CannotAct string
	// Wait is set while the guard refuses with InCooldown or WindowBudgetUsed: a normal wait, never a fault.
	Wait *Wait
	// ProtectPreview is what protect would repay and sell right now, from the guard's own previewProtect, when the
	// health factor is under the trigger and the guard would run. Nil otherwise.
	ProtectPreview *ProtectPreview
}

// ProtectPreview is the guard's plan for one protect: the USDC repay and the stock slice (token units). RestToWallet
// is set when the guarded stock's reserve is frozen: the unsold rest of the slice then goes to the borrower's wallet,
// not back into the loan.
type ProtectPreview struct {
	Repay, Slice *big.Int
	RestToWallet bool
}

// ReadGuard reads the rule, the Giver and Taker approvals, the allowance left, the stock supplied and the
// market causes that stop protect. Nothing is cached and errors never contain the RPC address.
// Every call asks at one block, the head read first, so the position and the guard's state are never from two blocks.
func (r *Reader) ReadGuard(ctx context.Context, borrower common.Address) (GuardView, error) {
	at, err := r.atHead(ctx)
	if err != nil {
		return GuardView{}, fmt.Errorf("guard read: %w", rpcerr.Safe(err))
	}
	return at.readGuardHere(ctx, borrower)
}

func (r *Reader) readGuardHere(ctx context.Context, borrower common.Address) (GuardView, error) {
	g, err := r.readGuard(ctx, borrower)
	if err != nil {
		return GuardView{}, fmt.Errorf("guard read: %w", rpcerr.Safe(err))
	}
	return g, nil
}

// ReadPageGuard is ReadGuard plus one read for the page: whether the guarded stock is turned off or capped under the smallest
// repay. Above the trigger, and during a cooldown, the guard refuses before it looks at the cap, so only the cap itself tells.
// The keeper reads with ReadGuard and does not make this call. The cap is read at the same block as the rest.
func (r *Reader) ReadPageGuard(ctx context.Context, borrower common.Address) (GuardView, error) {
	at, err := r.atHead(ctx)
	if err != nil {
		return GuardView{}, fmt.Errorf("guard read: %w", rpcerr.Safe(err))
	}
	v, err := at.readGuardHere(ctx, borrower)
	if err != nil || !v.Rule.Active {
		return v, err
	}
	sliceCap, err := readUint(ctx, at.eth, r.cfg.GuardABI, r.cfg.Guard, "sliceCap", big.NewInt(int64(v.Rule.GuardedStock)))
	if err != nil {
		return GuardView{}, fmt.Errorf("guard read: %w", rpcerr.Safe(err))
	}
	// The owner can only lower a cap, so both stay that way.
	switch {
	case sliceCap.Sign() == 0:
		v.CannotAct = "stockOff"
	case sliceCap.Cmp(v.Limits.MinRepay) < 0:
		v.CannotAct = "stockCapped"
	}
	return v, nil
}

func (r *Reader) readGuard(ctx context.Context, borrower common.Address) (GuardView, error) {
	eth, cfg := r.eth, r.cfg
	guard := cfg.Guard
	v := GuardView{AllowanceLeft: new(big.Int), Supplied: new(big.Int), MinSlice: new(big.Int)}
	if at, ok := eth.(atBlock); ok {
		v.Block = at.head.Number.Uint64()
	}
	var data AccountData
	var usdcRes reserveData
	// The reads that depend on nothing run together; the ones that need an answer (the approvals need the giver and the taker, the holdings need the rule)
	// run after. The error is the first failure in this order, as when they ran one after another.
	if err := parallel(
		func() (err error) { data, err = ReadAccountData(ctx, eth, cfg.Spoke, borrower); return },
		func() (err error) { v.Giver, err = readAddress(ctx, eth, cfg.GuardABI, guard, "giver"); return },
		func() (err error) { v.Taker, err = readAddress(ctx, eth, cfg.GuardABI, guard, "taker"); return },
		func() (err error) { v.Limits, err = readLimits(ctx, eth, cfg.GuardABI, guard); return },
		func() (err error) { v.Rule, err = readRule(ctx, eth, cfg.GuardABI, guard, borrower); return },
		func() (err error) { usdcRes, err = readReserve(ctx, eth, cfg.Spoke, usdcReserve); return },
		func() (err error) {
			v.DebtUnits, err = readUint(ctx, eth, positionsABI, cfg.Spoke, "getUserTotalDebt", big.NewInt(usdcReserve), borrower)
			return
		},
	); err != nil {
		return GuardView{}, err
	}
	v.HasLoan = data.BorrowCount.Sign() > 0
	if v.HasLoan {
		v.HealthFactor = data.HealthFactor
	}
	v.UsdcToken = usdcRes.Underlying
	if err := parallel(
		func() (err error) {
			v.GiverApproved, err = isPositionManager(ctx, eth, cfg.Spoke, borrower, v.Giver)
			return
		},
		func() (err error) {
			v.TakerApproved, err = isPositionManager(ctx, eth, cfg.Spoke, borrower, v.Taker)
			return
		},
		func() (err error) {
			v.Holdings, err = readHoldings(ctx, eth, cfg.Spoke, borrower, guardedStockOf(v.Rule))
			return
		},
	); err != nil {
		return GuardView{}, err
	}

	supplied := 0
	for _, h := range v.Holdings {
		if h.Supplied.Sign() > 0 {
			supplied++
		}
	}
	v.StockIsOnlyCollateral = data.ActiveCollateralCount != nil && data.ActiveCollateralCount.Cmp(big.NewInt(1)) == 0 && supplied == 1

	in := StatusInput{RuleActive: v.Rule.Active, GiverApproved: v.GiverApproved, TakerApproved: v.TakerApproved}
	if v.Rule.Active {
		if err := r.readRuleFigures(ctx, borrower, &v, &in); err != nil {
			return GuardView{}, err
		}
	}
	v.Status = Status(in)
	return v, nil
}

// readRuleFigures fills the stock figures and the market causes for an active rule.
func (r *Reader) readRuleFigures(ctx context.Context, borrower common.Address, v *GuardView, in *StatusInput) error {
	eth, cfg := r.eth, r.cfg
	stock := big.NewInt(int64(v.Rule.GuardedStock))
	var oracle common.Address
	var stockRes, usdcRes reserveData
	if err := parallel(
		func() (err error) {
			v.AllowanceLeft, err = readUint(ctx, eth, guardReadABI, v.Taker, "withdrawAllowance", cfg.Spoke, stock, borrower, cfg.Guard)
			return
		},
		func() (err error) {
			v.Supplied, err = readUint(ctx, eth, positionsABI, cfg.Spoke, "getUserSuppliedAssets", stock, borrower)
			return
		},
		func() error {
			out, err := call(ctx, eth, cfg.Spoke, "ORACLE")
			if err != nil {
				return err
			}
			oracle = out[0].(common.Address)
			return nil
		},
		func() (err error) { stockRes, err = readReserve(ctx, eth, cfg.Spoke, v.Rule.GuardedStock); return },
		func() (err error) { usdcRes, err = readReserve(ctx, eth, cfg.Spoke, usdcReserve); return },
	); err != nil {
		return err
	}
	var stockPrice, usdcPrice *big.Int
	var paused, old string
	preview := v.HasLoan && v.HealthFactor.Cmp(v.Rule.Trigger) < 0
	var reason, cause string
	var wait *Wait
	var plan *ProtectPreview
	// The prices, the market causes and the preview of a protect need the oracle and nothing from each other.
	fns := []func() error{
		func() (err error) { stockPrice, err = readPrice(ctx, eth, oracle, v.Rule.GuardedStock); return },
		func() (err error) { usdcPrice, err = readPrice(ctx, eth, oracle, usdcReserve); return },
		func() (err error) {
			paused, old, err = r.marketCauses(ctx, borrower, oracle, v.Rule.GuardedStock)
			return
		},
	}
	if preview {
		fns = append(fns, func() (err error) { reason, cause, wait, plan, err = r.previewProtect(ctx, borrower); return })
	}
	if err := parallel(fns...); err != nil {
		return err
	}
	v.MinSlice = MinSlice(v.DebtUnits, usdcPrice, stockPrice, pow10(usdcRes.Decimals), pow10(stockRes.Decimals), v.Limits.Slice())
	if preview {
		v.StuckReason, v.CannotAct, v.Wait, v.ProtectPreview = reason, cause, wait, plan
	}
	in.AllowanceLeft, in.Supplied, in.MinSlice = v.AllowanceLeft, v.Supplied, v.MinSlice
	in.PausedStock, in.OldFeedStock, in.StuckReason, in.Wait = paused, old, v.StuckReason, v.Wait
	return nil
}

// marketCauses mirrors CollateralChecks.check: a paused collateral reserve, or a collateral stock whose feed
// is older than 25 hours, at the latest block's time. The guarded stock is always checked.
func (r *Reader) marketCauses(ctx context.Context, borrower, oracle common.Address, guarded int) (paused, old string, err error) {
	eth, cfg := r.eth, r.cfg
	var head *types.Header
	var count int
	if err := parallel(
		func() error {
			h, err := eth.HeaderByNumber(ctx, nil)
			if err != nil {
				return rpcerr.Safe(err)
			}
			head = h
			return nil
		},
		func() error {
			out, err := call(ctx, eth, cfg.Spoke, "getReserveCount")
			if err != nil {
				return err
			}
			count = int(out[0].(*big.Int).Int64())
			return nil
		},
	); err != nil {
		return "", "", err
	}
	now := time.Unix(int64(head.Time), 0)
	type cause struct {
		paused, old bool
	}
	causes := make([]cause, count)
	fns := make([]func() error, count)
	// Each reserve is read on its own chain, all reserves together; the first paused and the first old are then taken in reserve order, as before.
	for id := range count {
		fns[id] = func() error {
			rid := big.NewInt(int64(id))
			if id != guarded {
				status, err := call(ctx, eth, cfg.Spoke, "getUserReserveStatus", rid, borrower)
				if err != nil {
					return err
				}
				supplied, err := readUint(ctx, eth, positionsABI, cfg.Spoke, "getUserSuppliedAssets", rid, borrower)
				if err != nil {
					return err
				}
				if !status[0].(bool) || supplied.Sign() == 0 {
					return nil
				}
			}
			cfgOut, err := callABI(ctx, eth, guardReadABI, cfg.Spoke, "getReserveConfig", rid)
			if err != nil {
				return err
			}
			causes[id].paused = reserveIsPaused(cfgOut[0])
			if id == usdcReserve {
				return nil
			}
			srcOut, err := callABI(ctx, eth, guardReadABI, oracle, "getReserveSource", rid)
			if err != nil {
				return err
			}
			roundOut, err := callABI(ctx, eth, guardReadABI, srcOut[0].(common.Address), "latestRoundData")
			if err != nil {
				return err
			}
			updatedAt := time.Unix(roundOut[3].(*big.Int).Int64(), 0)
			causes[id].old = now.Sub(updatedAt) > maxFeedAge
			return nil
		}
	}
	if err := parallel(fns...); err != nil {
		return "", "", err
	}
	for id, c := range causes {
		symbol := reserveSymbols[id]
		if c.paused && paused == "" {
			paused = symbol
		}
		if c.old && old == "" {
			old = symbol
		}
	}
	return paused, old, nil
}

func reserveIsPaused(v any) bool {
	c := *abi.ConvertType(v, new(struct {
		CollateralRisk       *big.Int
		Paused               bool
		Frozen               bool
		Borrowable           bool
		ReceiveSharesEnabled bool
	})).(*struct {
		CollateralRisk       *big.Int
		Paused               bool
		Frozen               bool
		Borrowable           bool
		ReceiveSharesEnabled bool
	})
	return c.Paused
}

// previewProtect asks the guard what protect would do now. It returns the decoded refusal, or "" and the plan when
// protect would run. Refusals that are not market causes (see notMarketCauses) give "" and no plan.
func (r *Reader) previewProtect(ctx context.Context, borrower common.Address) (string, string, *Wait, *ProtectPreview, error) {
	input, err := previewProtectInput(r.cfg.GuardABI, borrower)
	if err != nil {
		return "", "", nil, nil, err
	}
	out, err := r.eth.CallContract(ctx, ethereum.CallMsg{To: &r.cfg.Guard, Data: input}, nil)
	if err == nil {
		preview, err := decodeProtectPreview(r.cfg.GuardABI, out)
		return "", "", nil, preview, err
	}
	if !isRevert(err) {
		return "", "", nil, nil, rpcerr.Safe(err)
	}
	refusal := revertReason(r.cfg.GuardABI, err)
	wait, err := r.ReadWait(ctx, borrower, refusal)
	if err != nil {
		return "", "", nil, nil, err
	}
	return stuckReason(refusal), cannotActCause(refusal), wait, nil, nil
}

// notMarketCauses are the guard's refusals that do not mean protect is stuck: the loan is above its trigger, the
// rule is off, or protect waits for the next window of the volume budget or for the end of the full cooldown.
var notMarketCauses = []string{"HealthAboveTrigger(", "RuleOff(", "WindowBudgetUsed(", "InCooldown("}

// underOneLimits names the guard's RepayLimit codes in HealthStaysUnderOne(limit, healthFactor), in its enum order.
var underOneLimits = []string{"caller's amount", "volume budget", "slice cap", "allowance", "guarded stock supplied"}

// stuckReason is the decoded refusal, or "" when the refusal is not a market cause. A loan under 1 that one protect
// cannot bring back gets a sentence that names the limit setting the repay, so the borrower knows what to raise.
func stuckReason(reason string) string {
	for _, notMarket := range notMarketCauses {
		if strings.HasPrefix(reason, notMarket) {
			return ""
		}
	}
	if code, ok := strings.CutPrefix(reason, "HealthStaysUnderOne(limit="); ok {
		code, _, _ = strings.Cut(code, ",")
		if i, err := strconv.Atoi(code); err == nil && i >= 0 && i < len(underOneLimits) {
			return "Loan is below 1. The " + underOneLimits[i] +
				" limits this protect, so it cannot bring the loan back."
		}
	}
	return reason
}

// cannotActCause names what a refusal of a loan under 1 needs, for the page's switch: "allowance" and "stock" (the
// borrower tops up or supplies), "cap" (the slice cap: the borrower repays), "waits" (the caller's amount and the
// volume budget: they clear without the borrower), "stockOff" (the owner turned the stock off for good: the borrower
// chooses another stock). Any other refusal gives "".
func cannotActCause(refusal string) string {
	// The owner turned the stock off for good: a slice cap only goes down, so a cap of 0 never rises.
	if strings.HasPrefix(refusal, "StockOff(") {
		return "stockOff"
	}
	code, ok := strings.CutPrefix(refusal, "HealthStaysUnderOne(limit=")
	if !ok {
		return ""
	}
	code, _, _ = strings.Cut(code, ",")
	switch code {
	case "0", "1":
		return "waits"
	case "2":
		return "cap"
	case "3":
		return "allowance"
	case "4":
		return "stock"
	}
	return ""
}

// decodeProtectPreview reads the repay, the slice and the rest-to-wallet flag from previewProtect's answer (the guard's Plan).
func decodeProtectPreview(guardABI abi.ABI, out []byte) (*ProtectPreview, error) {
	values, err := guardABI.Unpack("previewProtect", out)
	if err != nil || len(values) != 1 {
		return nil, fmt.Errorf("previewProtect answer: %v", err)
	}
	plan := *abi.ConvertType(values[0], new(struct {
		Borrower           common.Address
		Stock              *big.Int
		Repay              *big.Int
		Need               *big.Int
		Slice              *big.Int
		HealthFactorBefore *big.Int
		HealthFactorAfter  *big.Int
		Fee                *big.Int
		Tip                *big.Int
		OraclePrice        *big.Int
		TwapPrice          *big.Int
		FloorPrice         *big.Int
		RestToWallet       bool
	})).(*struct {
		Borrower           common.Address
		Stock              *big.Int
		Repay              *big.Int
		Need               *big.Int
		Slice              *big.Int
		HealthFactorBefore *big.Int
		HealthFactorAfter  *big.Int
		Fee                *big.Int
		Tip                *big.Int
		OraclePrice        *big.Int
		TwapPrice          *big.Int
		FloorPrice         *big.Int
		RestToWallet       bool
	})
	return &ProtectPreview{Repay: plan.Repay, Slice: plan.Slice, RestToWallet: plan.RestToWallet}, nil
}

// LargestRepay is the caller repay amount that leaves the size to the guard: it repays the smaller of the
// caller amount and its own computed repay, so 2^256 - 1 always gives the computed repay.
var LargestRepay = new(big.Int).Sub(new(big.Int).Lsh(big.NewInt(1), 256), big.NewInt(1))

// previewProtectInput is the previewProtect call data for the borrower: no zero-tip request, and the largest
// caller repay amount, so the preview shows the guard's own plan.
func previewProtectInput(guardABI abi.ABI, borrower common.Address) ([]byte, error) {
	return guardABI.Pack("previewProtect", borrower, false, LargestRepay)
}

func readRule(ctx context.Context, eth ethereum.ContractCaller, a abi.ABI, guard, borrower common.Address) (Rule, error) {
	out, err := callABI(ctx, eth, a, guard, "ruleOf", borrower)
	if err != nil {
		return Rule{}, err
	}
	raw := *abi.ConvertType(out[0], new(struct {
		Trigger      *big.Int
		Target       *big.Int
		GuardedStock *big.Int
		Active       bool
	})).(*struct {
		Trigger      *big.Int
		Target       *big.Int
		GuardedStock *big.Int
		Active       bool
	})
	return Rule{Trigger: raw.Trigger, Target: raw.Target, GuardedStock: int(raw.GuardedStock.Int64()), Active: raw.Active}, nil
}

// guardedStockOf is the reserve of an active rule, or -1: the guarded stock is listed even with nothing supplied.
func guardedStockOf(r Rule) int {
	if r.Active {
		return r.GuardedStock
	}
	return -1
}

func readHoldings(ctx context.Context, eth ethereum.ContractCaller, spoke, user common.Address, alsoList int) ([]StockHolding, error) {
	var ids []int
	for id := range reserveSymbols {
		if id != usdcReserve {
			ids = append(ids, id)
		}
	}
	sort.Ints(ids)
	found := make([]*StockHolding, len(ids))
	fns := make([]func() error, len(ids))
	for i, id := range ids {
		fns[i] = func() error {
			supplied, err := readUint(ctx, eth, positionsABI, spoke, "getUserSuppliedAssets", big.NewInt(int64(id)), user)
			if err != nil {
				return err
			}
			if supplied.Sign() == 0 && id != alsoList {
				return nil
			}
			res, err := readReserve(ctx, eth, spoke, id)
			if err != nil {
				return err
			}
			found[i] = &StockHolding{ReserveID: id, Symbol: reserveSymbols[id], Decimals: res.Decimals, Supplied: supplied, Underlying: res.Underlying}
			return nil
		}
	}
	if err := parallel(fns...); err != nil {
		return nil, err
	}
	var out []StockHolding
	for _, h := range found {
		if h != nil {
			out = append(out, *h)
		}
	}
	sortHoldings(out)
	return out, nil
}

func sortHoldings(h []StockHolding) {
	for i := 1; i < len(h); i++ {
		for j := i; j > 0 && h[j].ReserveID < h[j-1].ReserveID; j-- {
			h[j], h[j-1] = h[j-1], h[j]
		}
	}
}

func isPositionManager(ctx context.Context, eth ethereum.ContractCaller, spoke, user, manager common.Address) (bool, error) {
	out, err := callABI(ctx, eth, guardReadABI, spoke, "isPositionManager", user, manager)
	if err != nil {
		return false, err
	}
	return out[0].(bool), nil
}

func readAddress(ctx context.Context, eth ethereum.ContractCaller, a abi.ABI, to common.Address, method string, args ...any) (common.Address, error) {
	out, err := callABI(ctx, eth, a, to, method, args...)
	if err != nil {
		return common.Address{}, err
	}
	addr, ok := out[0].(common.Address)
	if !ok {
		return common.Address{}, errors.New("not an address")
	}
	return addr, nil
}

func readUint(ctx context.Context, eth ethereum.ContractCaller, a abi.ABI, to common.Address, method string, args ...any) (*big.Int, error) {
	out, err := callABI(ctx, eth, a, to, method, args...)
	if err != nil {
		return nil, err
	}
	return out[0].(*big.Int), nil
}

func callABI(ctx context.Context, eth ethereum.ContractCaller, a abi.ABI, to common.Address, method string, args ...any) ([]any, error) {
	input, err := a.Pack(method, args...)
	if err != nil {
		return nil, err
	}
	out, err := eth.CallContract(ctx, ethereum.CallMsg{To: &to, Data: input}, nil)
	if err != nil {
		return nil, rpcerr.Safe(err)
	}
	return a.Unpack(method, out)
}

func pow10(decimals uint8) *big.Int {
	return new(big.Int).Exp(big.NewInt(10), big.NewInt(int64(decimals)), nil)
}
