// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ISpokePermits, ITakerPermits, SetUserPositionManagers, WithdrawPermit} from "./AavePermits.sol";
import {ICLPool} from "./AerodromeCL.sol";
import {IGiver, IHubDrawnIndex, IMorphoFlashLoan, ISpokeLoan, ISpokeOracle, ITakerWithdraw} from "./AaveV4Money.sol";
import {CollateralChecks} from "./CollateralChecks.sol";

/// @notice The Tutela guard: holds each borrower's rule. Not upgradable. It never holds borrow rights and
/// holds no tokens after any call.
///
/// Setup, top-up and revoke submit the borrower's own Aave signatures. The guard checks only that the
/// caller is the borrower and what each signature grants; Aave checks the signature (EIP-1271 for a
/// contract wallet), its nonce and its deadline. The guard sets no maximum deadline; the page asks for a
/// short one.
///
/// Protect: anyone may call it for a loan whose rule is on and whose health factor is under the trigger. The
/// guard computes every size from live Aave reads. The caller passes the borrower, a zero-tip flag and a caller
/// amount (maxRepay): protect(borrower, zeroTip, maxRepay). maxRepay caps the repay; when it cuts the repay under the
/// guard's own, the tip is the cut tip on that repay (share x repay up to the ceiling, with no minimum tip).
///
/// Ownership is two-step: a transfer takes effect when the new owner accepts. Renounce leaves no owner, so
/// every owner-only power stops for good.
contract TutelaGuard is Ownable2Step, ReentrancyGuardTransient {
    using SafeERC20 for IERC20;

    /// The trigger and target are health factors with 18 decimals.
    struct Rule {
        uint256 trigger;
        uint256 target;
        uint256 guardedStock;
        bool active;
    }

    /// The limit that set a protect's repay below the guard's own repay to the target: the caller's amount, the
    /// window's budget left (a call for exactly the budget left), the slice cap, the withdraw allowance, or the
    /// guarded stock supplied.
    enum RepayLimit {
        CallerAmount,
        WindowBudget,
        SliceCap,
        Allowance,
        GuardedStock
    }

    /// One protect, as the guard sizes it. USDC amounts have 6 decimals; health factors have 18.
    struct Plan {
        address borrower;
        uint256 stock;
        uint256 repay;
        /// The USDC the sale must raise: repay + fee + tip.
        uint256 need;
        /// The guarded stock withdrawn: the need at the floor price, rounded up. It is also the most stock the
        /// sale may use.
        uint256 slice;
        uint256 healthFactorBefore;
        /// From the spoke's reads after this repay and this full withdrawal, before any stock goes back.
        uint256 healthFactorAfter;
        /// Tutela's fee: a share of the repay, rounded down.
        uint256 fee;
        /// The tip to the caller of protect; 0 when the caller asks for none.
        uint256 tip;
        /// Prices in USDC per whole stock, 18 decimals: the Aave oracle (stock price over USDC price), the
        /// pool's TWAP, and the floor = max(oracle, TWAP) x (1 - band), rounded up.
        uint256 oraclePrice;
        uint256 twapPrice;
        uint256 floorPrice;
        /// The guarded stock's reserve is frozen, so Aave takes no supply: the unsold rest goes to the borrower's
        /// wallet, not back into the loan, and the health factor after is healthFactorAfter (ADR 0005).
        bool restToWallet;
    }

    /// The loan as the spoke counts it, with each collateral weighted by its reserve's latest collateral factor.
    struct LoanReads {
        /// Sum of collateral factor (bps) x value. Value = amount x price x 10^(18 - decimals); 1e26 is 1 USD.
        uint256 weighted;
        /// Sum of debt (drawn + premium, in ray) x price x 10^(18 - decimals).
        uint256 debtValueRay;
        /// USDC debt, drawn + premium, as the spoke reports it (rounded up).
        uint256 liveDebt;
        /// Guarded stock supplied, and the supply shares behind it.
        uint256 supplied;
        uint256 suppliedShares;
        /// The USDC debt's drawn index (ray): the asset units one drawn share is worth.
        uint256 drawnIndex;
        /// Latest collateral factor of the guarded stock (bps); 0 when the stock is not collateral.
        uint256 stockFactor;
        /// Aave oracle prices in USD, 8 decimals, and the token units.
        uint256 stockPrice;
        uint256 usdcPrice;
        uint256 stockUnit;
        uint256 usdcUnit;
        /// USDC per whole stock, 18 decimals (see Plan).
        uint256 oraclePrice;
        uint256 twapPrice;
        uint256 floorPrice;
    }

    /// A borrower's volume budget and full cooldown, kept per borrower through revoke and setup again: the repay
    /// counted in the current short window, by any caller, and when the full cooldown ends (0 if none started).
    struct Budget {
        uint256 windowStart;
        uint256 repaidInWindow;
        uint256 cooldownEnds;
    }

    uint256 public constant MIN_TRIGGER = 1.12e18;
    uint256 public constant MAX_TRIGGER = 1.35e18;
    uint256 public constant MIN_TARGET_ABOVE_TRIGGER = 0.05e18;
    uint256 public constant MAX_TARGET = 1.6e18;

    /// Tutela's fee at deploy: 0.1% of the repay (spec 4.4). The fee in force is `feeBps`, which the owner can
    /// only lower, so this is also its highest value.
    uint256 public constant FEE_BPS = 10;
    /// The tip is never above this share of the repay (X; start 2%). The allowance and balance limits size the
    /// tip at this share, so the full withdrawal always fits inside them.
    uint256 public constant TIP_MAX_BPS = 200;
    /// The sale never takes more than this share of the market value: the pool's fee and the sale's price impact
    /// together. The floor sits this far under the reference price.
    uint256 public constant BAND_CEILING_BPS = 250;
    /// Tip = min(max(share x repay, minimum tip), ceiling, TIP_MAX_BPS x repay); on a call the caller cut under the
    /// guard's own repay and the budget left, min(share x repay, ceiling) with no minimum tip. Starting values.
    uint256 public constant TIP_SHARE_BPS = 10;
    /// The minimum tip at deploy. The one in force is `minTip`, which the owner can set only between MIN_TIP_LOW and
    /// MIN_TIP_HIGH.
    uint256 public constant MIN_TIP = 0.1e6;
    uint256 public constant MIN_TIP_LOW = 0.05e6;
    uint256 public constant MIN_TIP_HIGH = 1e6;
    uint256 public constant TIP_CEILING = 25e6;
    /// The pool's TWAP window, in seconds (FORK_FACTS.md, TWAP window replay).
    uint32 public constant TWAP_WINDOW = 60;
    /// The set minimum repay (start $5). The minimum repay of one protect is the lower of this and the live debt.
    uint256 public constant MIN_REPAY = 5e6;
    /// The short window of the volume budget: inside one window, the repays of every caller for one borrower add
    /// up to at most the guarded stock's slice cap. A new window starts with the first protect after it ends.
    uint256 public constant BUDGET_WINDOW = 2 minutes;
    /// A protect after which Aave's health factor is at or above the rule's target stops every protect for that
    /// borrower for this long.
    uint256 public constant FULL_COOLDOWN = 15 minutes;

    uint256 private constant BPS = 10_000;
    /// Pool fees are in ppm; the band ceiling in ppm is BAND_CEILING_BPS x 100.
    uint256 private constant PPM = 1_000_000;
    uint256 private constant BAND_CEILING_PPM = BAND_CEILING_BPS * (PPM / BPS);
    uint256 private constant RAY = 1e27;
    /// Aave refuses a withdraw that leaves the health factor under this (the spoke's HealthFactorBelowThreshold).
    uint256 private constant AAVE_MIN_HEALTH_FACTOR = 1e18;
    /// The swap's price limit for a stock-to-USDC sale (token1 in): the pool's highest price, so the swap never
    /// stops early on price. The floor is enforced by the maximum stock input instead.
    uint160 private constant MAX_SQRT_PRICE_LESS_ONE = 1461446703485210103287273052203988822378723970342 - 1;

    /// Reserve ids on the Coinbase Stocks spoke: 0 to 6 and 8 are stocks, 7 is USDC.
    uint256 private constant USDC_RESERVE = 7;
    uint256 private constant LAST_STOCK_RESERVE = 8;

    ISpokePermits public immutable spoke;
    address public immutable giver;
    ITakerPermits public immutable taker;
    IMorphoFlashLoan public immutable morpho;
    IERC20 public immutable usdc;
    /// Receives the fee. Fixed at deploy.
    address public immutable feeRecipient;

    /// Per stock reserve, the largest repay of one protect, in USDC. A cap of 0 turns that stock off.
    uint256[9] private _sliceCaps;
    /// Per stock reserve, its one stock/USDC pool. Fixed at deploy; 0 for the USDC reserve.
    address[9] private _pools;
    /// The fee in force, in bps of the repay. Starts at FEE_BPS; the owner can only lower it.
    uint256 public feeBps = FEE_BPS;
    mapping(address borrower => Rule) private _rules;
    /// Aave signatures this guard already processed. An Aave nonce is unique per borrower and per signing
    /// contract (the spoke or the Taker), so the three keys name one signature.
    mapping(address borrower => mapping(address aaveContract => mapping(uint256 nonce => bool))) private _used;
    // Declared after the rules, so the storage slots above keep the layout tools and tests read.
    /// The minimum tip in force, in USDC (6 decimals).
    uint256 public minTip = MIN_TIP;
    mapping(address borrower => Budget) private _budgets;
    /// Set by the Morpho callback for the receipt of the same protect.
    uint256 private transient _stockSold;
    uint256 private transient _stockResupplied;
    /// The pool of the sale in progress; only it may call the swap callback.
    address private transient _salePool;

    event RuleSet(address indexed borrower, uint256 guardedStock, uint256 trigger, uint256 target);
    event Revoked(address indexed borrower, uint256 guardedStock);
    event FeeLowered(uint256 feeBps);
    event SliceCapLowered(uint256 indexed reserveId, uint256 cap);
    event MinTipSet(uint256 minTip);
    /// The receipt of one protect, fields in the order of spec 4.4. USDC amounts have 6 decimals, stock amounts
    /// the stock's 8, prices are USDC per whole stock with 18 decimals, health factors have 18 decimals. The
    /// health factor after is Aave's, after the unsold stock went back.
    event Receipt(
        address indexed borrower,
        uint256 indexed stock,
        uint256 repay,
        uint256 stockWithdrawn,
        uint256 stockSold,
        uint256 stockResupplied,
        uint256 usdcReceived,
        uint256 oraclePrice,
        uint256 twapPrice,
        uint256 floorPrice,
        uint256 fee,
        uint256 tip,
        uint256 healthFactorBefore,
        uint256 healthFactorAfter,
        address indexed caller
    );

    error NotYourSignature();
    error WrongPositionManagers();
    error WrongPermit();
    error NotAStock(uint256 reserveId);
    error BadTrigger(uint256 trigger);
    error BadTarget(uint256 trigger, uint256 target);
    error RuleOn();
    error RuleOff();
    error SignatureUsed();
    error HealthAboveTrigger(uint256 healthFactor, uint256 trigger);
    error StockOff(uint256 reserveId);
    error RepayBelowMinimum(uint256 repay, uint256 minimumRepay);
    error HealthNotRaised(uint256 before, uint256 afterProtect);
    error NotMorpho();
    error WrongPool(uint256 reserveId);
    error NoFeeRecipient();
    /// The owner asked for a fee above the one in force.
    error FeeNotLowered(uint256 feeBps, uint256 requested);
    error NotThePool();
    /// The pool asked for more stock than the floor allows.
    error Oversell(uint256 stockIn, uint256 maxStockIn);
    error SaleShort(uint256 received, uint256 need);
    /// The pool's fee leaves no room under the band ceiling: protect waits until it falls.
    error FeeAtCeiling(uint256 reserveId, uint256 feePpm);
    /// This repay would take the borrower's repays in the current window above the slice cap.
    error WindowBudgetUsed(uint256 repaidInWindow, uint256 repay, uint256 cap);
    /// The owner asked for a slice cap above the one in force.
    error SliceCapNotLowered(uint256 reserveId, uint256 cap, uint256 requested);
    error MinTipOutOfBounds(uint256 requested);
    /// A protect reached the target less than FULL_COOLDOWN ago; protect runs again from `endsAt` on.
    error InCooldown(uint256 endsAt);
    /// Aave would refuse the withdraw: right after it the loan's health factor would be under 1. `limit` set the
    /// repay too small to bring the loan back; `healthFactor` is the modeled one after the withdraw, with the
    /// rounding margin.
    error HealthStaysUnderOne(RepayLimit limit, uint256 healthFactor);

    /// @param pools_ Per reserve id, the stock's USDC pool (USDC token0, the stock token1); 0 for the USDC reserve.
    /// @param sliceCaps_ Slice cap per reserve id, in USDC; the USDC reserve's entry must be 0.
    constructor(
        address spoke_,
        address giver_,
        address taker_,
        address morpho_,
        address[9] memory pools_,
        uint256[9] memory sliceCaps_,
        address feeRecipient_,
        address owner_
    ) Ownable(owner_) {
        if (sliceCaps_[USDC_RESERVE] != 0) revert NotAStock(USDC_RESERVE);
        if (feeRecipient_ == address(0)) revert NoFeeRecipient();
        spoke = ISpokePermits(spoke_);
        giver = giver_;
        taker = ITakerPermits(taker_);
        morpho = IMorphoFlashLoan(morpho_);
        usdc = IERC20(ISpokeLoan(spoke_).getReserve(USDC_RESERVE).underlying);
        feeRecipient = feeRecipient_;
        _sliceCaps = sliceCaps_;
        _checkPools(ISpokeLoan(spoke_), pools_);
        _pools = pools_;
    }

    function sliceCap(uint256 reserveId) external view returns (uint256) {
        return _sliceCaps[reserveId];
    }

    function pool(uint256 reserveId) external view returns (address) {
        return _pools[reserveId];
    }

    /// The effective band of the stock's pool, in ppm: the band ceiling less the pool's fee now, the room the
    /// sale has for price impact. Reverts FeeAtCeiling when the fee is at or above the ceiling.
    function effectiveBand(uint256 reserveId) external view returns (uint256) {
        return _effectiveBand(reserveId);
    }

    function ruleOf(address borrower) external view returns (Rule memory) {
        return _rules[borrower];
    }

    /// The borrower's volume budget as stored: the window of the last protect and the repay counted in it.
    function budgetOf(address borrower) external view returns (Budget memory) {
        return _budgets[borrower];
    }

    /// The repay a protect may make now: the guarded stock's slice cap less the repay counted in the borrower's
    /// current window. 0 with no rule on, and 0 during the full cooldown, when no protect runs.
    function budgetLeft(address borrower) external view returns (uint256) {
        Rule memory rule = _rules[borrower];
        if (!rule.active || block.timestamp < _budgets[borrower].cooldownEnds) return 0;
        uint256 cap = _sliceCaps[rule.guardedStock];
        uint256 used = _repaidInWindow(borrower);
        return cap > used ? cap - used : 0;
    }

    /// Turns the guard on for the caller's loan in one transaction. `managers` approves the Giver and the
    /// Taker as the caller's position managers; `permit` grants the guard a Taker withdraw allowance (the
    /// allowance cap) for the guarded stock. Change the guarded stock by revoke, then setup again.
    function setup(
        SetUserPositionManagers calldata managers,
        bytes calldata managersSignature,
        WithdrawPermit calldata permit,
        bytes calldata permitSignature,
        uint256 trigger,
        uint256 target
    ) external {
        if (managers.onBehalfOf != msg.sender) revert NotYourSignature();
        if (_rules[msg.sender].active) revert RuleOn();
        _checkManagers(managers);
        uint256 stock = permit.reserveId;
        if (stock == USDC_RESERVE || stock > LAST_STOCK_RESERVE) revert NotAStock(stock);
        _checkPermit(permit, stock);
        if (permit.amount == 0) revert WrongPermit();
        _checkRule(trigger, target);

        _approveManagers(managers, managersSignature);
        _approveWithdraw(permit, permitSignature);
        _rules[msg.sender] = Rule(trigger, target, stock, true);
        emit RuleSet(msg.sender, stock, trigger, target);
    }

    /// The owner lowers the fee. A raise reverts; the same value is accepted and changes nothing. At fee 0
    /// protect skips the fee transfer, so a fee recipient that USDC blocks cannot stop protect.
    function lowerFee(uint256 newFeeBps) external onlyOwner {
        if (newFeeBps > feeBps) revert FeeNotLowered(feeBps, newFeeBps);
        feeBps = newFeeBps;
        emit FeeLowered(newFeeBps);
    }

    /// The owner lowers one stock's slice cap; 0 turns that stock off. A raise reverts; the same value changes nothing.
    function lowerSliceCap(uint256 reserveId, uint256 newCap) external onlyOwner {
        if (reserveId == USDC_RESERVE || reserveId > LAST_STOCK_RESERVE) revert NotAStock(reserveId);
        uint256 cap = _sliceCaps[reserveId];
        if (newCap > cap) revert SliceCapNotLowered(reserveId, cap, newCap);
        _sliceCaps[reserveId] = newCap;
        emit SliceCapLowered(reserveId, newCap);
    }

    /// The owner sets the minimum tip, only between MIN_TIP_LOW and MIN_TIP_HIGH.
    function setMinTip(uint256 newMinTip) external onlyOwner {
        if (newMinTip < MIN_TIP_LOW || newMinTip > MIN_TIP_HIGH) revert MinTipOutOfBounds(newMinTip);
        minTip = newMinTip;
        emit MinTipSet(newMinTip);
    }

    /// Changes the trigger and target of the caller's rule.
    function setRule(uint256 trigger, uint256 target) external {
        Rule storage rule = _rules[msg.sender];
        if (!rule.active) revert RuleOff();
        _checkRule(trigger, target);
        rule.trigger = trigger;
        rule.target = target;
        emit RuleSet(msg.sender, rule.guardedStock, trigger, target);
    }

    /// Sets a new allowance cap for the guarded stock from one Taker withdraw permit.
    function topUp(WithdrawPermit calldata permit, bytes calldata permitSignature) external {
        Rule storage rule = _rules[msg.sender];
        _checkPermit(permit, rule.guardedStock);
        if (!rule.active) revert RuleOff();
        if (permit.amount == 0) revert WrongPermit();
        _approveWithdraw(permit, permitSignature);
    }

    /// Sets the allowance cap to 0 from one Taker withdraw permit for 0, and turns the rule off. The
    /// borrower's Giver and Taker approvals stay: other apps may use those shared Aave contracts.
    function revoke(WithdrawPermit calldata permit, bytes calldata permitSignature) external {
        Rule storage rule = _rules[msg.sender];
        _checkPermit(permit, rule.guardedStock);
        if (permit.amount != 0) revert WrongPermit();
        _approveWithdraw(permit, permitSignature);
        rule.active = false;
        emit Revoked(msg.sender, rule.guardedStock);
    }

    /// Repays part of the borrower's loan with a Morpho flash loan, withdraws the matching slice of the
    /// guarded stock through the Taker, sells only what raises the need, and supplies the rest back. Then pays
    /// out in order: Morpho (it takes the flash loan back when the callback returns), the fee, the tip to the
    /// caller, and any USDC left by rounding to the borrower. The guard holds nothing after. Reverts unless the
    /// health factor rises.
    /// @param zeroTip The caller asks for no tip.
    /// @param maxRepay The most USDC the caller wants repaid (6 decimals). The repay is the smaller of this and the
    /// guard's own computed repay, also after the dust rule; the cap, floor and band stay the guard's. An amount
    /// under both the guard's repay and the window's budget left cuts the call, and a cut call tips the share with
    /// no minimum tip.
    function protect(address borrower, bool zeroTip, uint256 maxRepay) external nonReentrant {
        Plan memory plan = _plan(borrower, zeroTip, maxRepay);
        morpho.flashLoan(address(usdc), plan.repay, abi.encode(plan));
        if (plan.fee != 0) usdc.safeTransfer(feeRecipient, plan.fee);
        if (plan.tip != 0) usdc.safeTransfer(msg.sender, plan.tip);
        uint256 dust = usdc.balanceOf(address(this));
        if (dust != 0) usdc.safeTransfer(borrower, dust);
        uint256 healthFactorAfter = _loan().getUserAccountData(borrower).healthFactor;
        if (healthFactorAfter <= plan.healthFactorBefore) {
            revert HealthNotRaised(plan.healthFactorBefore, healthFactorAfter);
        }
        _countRepay(borrower, plan.repay);
        if (healthFactorAfter >= _rules[borrower].target) {
            _budgets[borrower].cooldownEnds = block.timestamp + FULL_COOLDOWN;
        }
        _emitReceipt(plan, healthFactorAfter);
    }

    /// The protect that would run now with the same arguments, or its revert. It runs the same plan as protect, so
    /// the repay, floor and slice agree, and it refuses a plan whose withdraw Aave would refuse under 1
    /// (HealthStaysUnderOne). It cannot see two checks that run only inside the call: Oversell, in the swap callback
    /// against what the pool really asks, and the borrower's position-manager approvals (with the Giver or Taker
    /// removed, Aave reverts Unauthorized). Only a simulated protect shows them.
    function previewProtect(address borrower, bool zeroTip, uint256 maxRepay) external view returns (Plan memory) {
        return _plan(borrower, zeroTip, maxRepay);
    }

    /// Morpho's flash-loan callback. Only Morpho, and only inside protect.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != address(morpho) || !_reentrancyGuardEntered()) revert NotMorpho();
        Plan memory plan = abi.decode(data, (Plan));
        usdc.forceApprove(giver, plan.repay);
        IGiver(giver).repayOnBehalfOf(address(spoke), USDC_RESERVE, plan.repay, plan.borrower);
        ITakerWithdraw(address(taker)).withdrawOnBehalfOf(address(spoke), plan.stock, plan.slice, plan.borrower);
        _stockSold = _sell(plan.stock, plan.slice, plan.need);
        _stockResupplied = _resupply(plan.stock, plan.borrower, plan.restToWallet);
        usdc.forceApprove(address(morpho), assets);
    }

    /// Sells at most `maxStockIn` of the stock for exactly `need` USDC: an exact-output swap on the stock's
    /// fixed pool. The swap callback refuses to pay more than `maxStockIn`, so the floor holds inside the swap.
    /// Returns the stock sold.
    function _sell(uint256 stock, uint256 maxStockIn, uint256 need) internal virtual returns (uint256) {
        ICLPool salePool = ICLPool(_pools[stock]);
        _salePool = address(salePool);
        (int256 usdcDelta, int256 stockDelta) =
            salePool.swap(address(this), false, -int256(need), MAX_SQRT_PRICE_LESS_ONE, abi.encode(maxStockIn));
        _salePool = address(0);
        if (uint256(-usdcDelta) != need) revert SaleShort(uint256(-usdcDelta), need);
        return uint256(stockDelta);
    }

    /// The pool's request for the stock it is owed. Only the pool of the sale in progress may call it.
    function uniswapV3SwapCallback(int256, int256 stockDelta, bytes calldata data) external {
        if (msg.sender != _salePool || _salePool == address(0)) revert NotThePool();
        uint256 maxStockIn = abi.decode(data, (uint256));
        if (stockDelta <= 0 || uint256(stockDelta) > maxStockIn) revert Oversell(uint256(stockDelta), maxStockIn);
        IERC20(ICLPool(msg.sender).token1()).safeTransfer(msg.sender, uint256(stockDelta));
    }

    /// Supplies all the guarded stock the guard holds back to the borrower's loan through the Giver, and returns the
    /// amount supplied. With `toWallet` (a frozen reserve), or if the supply reverts (ADR 0005), the guard sends the
    /// rest to the borrower's wallet instead, leaves no Giver approval and returns 0, so the repay still stands. A
    /// caller cannot force this path by starving the supply of gas: the 1/64 of the gas left after it is far too
    /// little for the rest of protect.
    function _resupply(uint256 stock, address borrower, bool toWallet) private returns (uint256) {
        IERC20 token = IERC20(_loan().getReserve(stock).underlying);
        uint256 rest = token.balanceOf(address(this));
        if (rest == 0) return 0;
        if (toWallet) {
            token.safeTransfer(borrower, rest);
            return 0;
        }
        token.forceApprove(giver, rest);
        try IGiver(giver).supplyOnBehalfOf(address(spoke), stock, rest, borrower) {
            return rest;
        } catch {
            token.forceApprove(giver, 0);
            token.safeTransfer(borrower, rest);
            return 0;
        }
    }

    function _emitReceipt(Plan memory plan, uint256 healthFactorAfter) private {
        emit Receipt(
            plan.borrower,
            plan.stock,
            plan.repay,
            plan.slice,
            _stockSold,
            _stockResupplied,
            // The sale reverts unless it pays exactly the need.
            plan.need,
            plan.oraclePrice,
            plan.twapPrice,
            plan.floorPrice,
            plan.fee,
            plan.tip,
            plan.healthFactorBefore,
            healthFactorAfter,
            msg.sender
        );
    }

    /// Spec 4.4 order: limits sized with the tip at its maximum share (or 0 on request); repay with the dust
    /// rule; minimum repay; need; slice rounded up.
    function _plan(address borrower, bool zeroTip, uint256 maxRepay) private view returns (Plan memory plan) {
        Rule memory rule = _rules[borrower];
        if (!rule.active) revert RuleOff();
        plan.restToWallet = CollateralChecks.check(_loan(), borrower, rule.guardedStock);
        plan.borrower = borrower;
        plan.stock = rule.guardedStock;
        plan.healthFactorBefore = _loan().getUserAccountData(borrower).healthFactor;
        if (plan.healthFactorBefore >= rule.trigger) revert HealthAboveTrigger(plan.healthFactorBefore, rule.trigger);
        _checkCooldown(borrower);
        uint256 cap = _sliceCaps[plan.stock];
        if (cap == 0) revert StockOff(plan.stock);

        LoanReads memory reads = _readLoan(borrower, plan.stock);
        uint256 needPerRepayBps = BPS + _feeBps() + (zeroTip ? 0 : TIP_MAX_BPS);
        uint256 toTarget = _repayToTarget(reads, rule.target, zeroTip);
        // The slice can never exceed the supplied stock, so an allowance above it (the Taker stores an unlimited
        // allowance as type(uint256).max) limits nothing more.
        uint256 allowance = taker.withdrawAllowance(address(spoke), plan.stock, borrower, address(this));
        uint256 allowanceLimit = _repayLimit(reads, Math.min(allowance, reads.supplied), needPerRepayBps);
        uint256 balanceLimit = _repayLimit(reads, reads.supplied, needPerRepayBps);
        uint256 repay =
            Math.min(Math.min(toTarget, reads.liveDebt), Math.min(cap, Math.min(allowanceLimit, balanceLimit)));
        uint256 minimumRepay = Math.min(MIN_REPAY, reads.liveDebt);
        // Dust rule: repay the live debt in full rather than leave less than the minimum repay.
        if (
            reads.liveDebt - repay < minimumRepay && reads.liveDebt <= cap && reads.liveDebt <= allowanceLimit
                && reads.liveDebt <= balanceLimit
        ) {
            repay = reads.liveDebt;
        }
        // The caller's amount is a hard ceiling, also over the dust rule.
        bool cut = _isCut(borrower, repay, maxRepay, cap);
        repay = Math.min(repay, maxRepay);
        if (repay == 0 || (repay < minimumRepay && repay != toTarget && repay != reads.liveDebt)) {
            revert RepayBelowMinimum(repay, minimumRepay);
        }
        _checkBudget(borrower, repay, cap);

        plan.repay = repay;
        plan.fee = repay * _feeBps() / BPS;
        plan.tip = zeroTip ? 0 : cut ? _cutTip(repay) : _tip(repay);
        plan.need = repay + plan.fee + plan.tip;
        plan.slice = _withdrawFor(reads, plan.need);
        plan.oraclePrice = reads.oraclePrice;
        plan.twapPrice = reads.twapPrice;
        plan.floorPrice = reads.floorPrice;
        plan.healthFactorAfter = _healthFactorAfter(reads, repay, plan.slice);
        if (plan.healthFactorAfter <= plan.healthFactorBefore) {
            revert HealthNotRaised(plan.healthFactorBefore, plan.healthFactorAfter);
        }
        _checkAboveOne(plan, reads, maxRepay, cap, needPerRepayBps);
    }

    /// Aave checks the health factor right after the withdraw (the repay comes first) and refuses it under 1, so
    /// the plan refuses first, with the limit that set the repay. A repay of the whole debt leaves none, so Aave
    /// lets any withdraw through.
    function _checkAboveOne(
        Plan memory plan,
        LoanReads memory reads,
        uint256 maxRepay,
        uint256 cap,
        uint256 needPerRepayBps
    ) private view {
        if (plan.repay == reads.liveDebt) return;
        // Aave rounds its share math in its own favour. A repay burns whole drawn shares, rounded down, so the debt
        // can fall by up to one share's worth (the drawn index, in USDC units) less than the repay, plus a unit for
        // the premium debt. A withdraw burns whole supply shares, rounded up, so the stock can fall by up to one
        // share's worth more than the slice, plus a unit. The check models both at their worst (FORK_FACTS.md,
        // Guard policy).
        uint256 debtUnits = Math.ceilDiv(reads.drawnIndex, RAY) + 1;
        uint256 stockUnits = (reads.suppliedShares == 0 ? 1 : Math.ceilDiv(reads.supplied, reads.suppliedShares)) + 1;
        uint256 rounded =
            _healthFactorAfter(reads, plan.repay - Math.min(plan.repay, debtUnits), plan.slice + stockUnits);
        if (rounded >= AAVE_MIN_HEALTH_FACTOR) return;
        revert HealthStaysUnderOne(_limitOf(plan, reads, maxRepay, cap, needPerRepayBps), rounded);
    }

    /// The limit that set a repay short of the target: a guard limit the repay equals (slice cap, then allowance,
    /// then guarded stock supplied), else the caller's amount, which is the window's budget when it asks for
    /// exactly the budget left.
    function _limitOf(Plan memory plan, LoanReads memory reads, uint256 maxRepay, uint256 cap, uint256 needPerRepayBps)
        private
        view
        returns (RepayLimit)
    {
        if (plan.repay == cap) return RepayLimit.SliceCap;
        uint256 allowance = taker.withdrawAllowance(address(spoke), plan.stock, plan.borrower, address(this));
        uint256 balanceLimit = _repayLimit(reads, reads.supplied, needPerRepayBps);
        uint256 allowanceLimit = _repayLimit(reads, Math.min(allowance, reads.supplied), needPerRepayBps);
        if (plan.repay == allowanceLimit && allowanceLimit < balanceLimit) return RepayLimit.Allowance;
        if (plan.repay == balanceLimit) return RepayLimit.GuardedStock;
        uint256 used = _repaidInWindow(plan.borrower);
        return used != 0 && used < cap && maxRepay == cap - used ? RepayLimit.WindowBudget : RepayLimit.CallerAmount;
    }

    function _checkCooldown(address borrower) private view {
        uint256 cooldownEnds = _budgets[borrower].cooldownEnds;
        if (block.timestamp < cooldownEnds) revert InCooldown(cooldownEnds);
    }

    /// A call is cut when the caller's amount is under both the guard's own repay and the budget left in the window,
    /// so a call for the budget left is uncut. After it the window is full: at most one such call per window.
    function _isCut(address borrower, uint256 repay, uint256 maxRepay, uint256 cap) private view returns (bool) {
        uint256 used = _repaidInWindow(borrower);
        uint256 left = cap > used ? cap - used : 0;
        return maxRepay < Math.min(repay, left);
    }

    /// Refuses a repay that would take the window's repays above the slice cap. It never shrinks the repay.
    function _checkBudget(address borrower, uint256 repay, uint256 cap) private view {
        uint256 repaidInWindow = _repaidInWindow(borrower);
        if (repaidInWindow + repay > cap) revert WindowBudgetUsed(repaidInWindow, repay, cap);
    }

    /// The repay counted in the borrower's current window; 0 once the window has ended.
    function _repaidInWindow(address borrower) private view returns (uint256) {
        Budget memory budget = _budgets[borrower];
        return block.timestamp < budget.windowStart + BUDGET_WINDOW ? budget.repaidInWindow : 0;
    }

    /// Adds the repay this protect made to the borrower's window, starting a new window if the last one ended.
    function _countRepay(address borrower, uint256 repay) private {
        Budget storage budget = _budgets[borrower];
        if (block.timestamp >= budget.windowStart + BUDGET_WINDOW) {
            budget.windowStart = block.timestamp;
            budget.repaidInWindow = 0;
        }
        budget.repaidInWindow += repay;
    }

    /// The live loan. Each collateral counts at its reserve's latest dynamic config key, read now: the withdraw
    /// inside protect moves the user to that key, and Aave's health check at the withdraw uses it.
    function _readLoan(address borrower, uint256 stock) private view returns (LoanReads memory reads) {
        ISpokeLoan loan = _loan();
        ISpokeOracle oracle = ISpokeOracle(loan.ORACLE());
        uint256 count = loan.getReserveCount();
        for (uint256 r; r < count; r++) {
            _addReserve(reads, loan, oracle, r, borrower, stock);
        }
        reads.liveDebt = loan.getUserTotalDebt(USDC_RESERVE, borrower);
        reads.supplied = loan.getUserSuppliedAssets(stock, borrower);
        reads.suppliedShares = loan.getUserPosition(stock, borrower).suppliedShares;
        reads.stockPrice = oracle.getReservePrice(stock);
        reads.usdcPrice = oracle.getReservePrice(USDC_RESERVE);
        reads.stockUnit = 10 ** loan.getReserve(stock).decimals;
        reads.usdcUnit = 10 ** loan.getReserve(USDC_RESERVE).decimals;
        _readFloor(reads, stock);
    }

    function _addReserve(
        LoanReads memory reads,
        ISpokeLoan loan,
        ISpokeOracle oracle,
        uint256 r,
        address borrower,
        uint256 stock
    ) private view {
        (bool collateral, bool borrowing) = loan.getUserReserveStatus(r, borrower);
        if (!collateral && !borrowing) return;
        ISpokeLoan.Reserve memory reserve = loan.getReserve(r);
        uint256 valuePerUnit = oracle.getReservePrice(r) * 10 ** (18 - reserve.decimals);
        if (collateral) {
            uint256 factor = loan.getDynamicReserveConfig(r, reserve.dynamicConfigKey).collateralFactor;
            reads.weighted += factor * loan.getUserSuppliedAssets(r, borrower) * valuePerUnit;
            if (r == stock) reads.stockFactor = factor;
        }
        if (borrowing) {
            uint256 drawnIndex = IHubDrawnIndex(reserve.hub).getAssetDrawnIndex(reserve.assetId);
            if (r == USDC_RESERVE) reads.drawnIndex = drawnIndex;
            uint256 debtRay = uint256(loan.getUserPosition(r, borrower).drawnShares) * drawnIndex
                + loan.getUserPremiumDebtRay(r, borrower);
            reads.debtValueRay += debtRay * valuePerUnit;
        }
    }

    /// The floor: max(oracle, TWAP) x (1 - band ceiling), rounded up, in USDC per whole stock with 18 decimals. The
    /// sale's maximum stock input is the need at this price, so the pool's fee and the sale's price impact together
    /// can take at most the band ceiling; a worse fill reverts. A fee at or above the ceiling refuses first. A push
    /// of the pool's price inside this transaction cannot move the TWAP.
    /// Every price here rounds up, so the floor never rounds in the borrower's disfavour.
    function _readFloor(LoanReads memory reads, uint256 stock) private view {
        _effectiveBand(stock);
        reads.oraclePrice = Math.mulDiv(reads.stockPrice, 1e18, reads.usdcPrice, Math.Rounding.Ceil);
        reads.twapPrice = _twapPrice(ICLPool(_pools[stock]), reads.stockUnit, reads.usdcUnit);
        uint256 referencePrice = Math.max(reads.oraclePrice, reads.twapPrice);
        reads.floorPrice = Math.mulDiv(referencePrice, PPM - BAND_CEILING_PPM, PPM, Math.Rounding.Ceil);
    }

    /// The band ceiling less the pool's fee now, in ppm. The fee is the one the next swap in this block charges.
    function _effectiveBand(uint256 stock) private view returns (uint256) {
        if (stock > LAST_STOCK_RESERVE || stock == USDC_RESERVE) revert NotAStock(stock);
        uint256 feePpm = ICLPool(_pools[stock]).fee();
        if (feePpm >= BAND_CEILING_PPM) revert FeeAtCeiling(stock, feePpm);
        return BAND_CEILING_PPM - feePpm;
    }

    /// The pool's mean price over the TWAP window, in USDC per whole stock with 18 decimals. The pool's tick
    /// prices stock units per USDC unit as 1.0001^tick; the mean tick is rounded toward negative infinity, which
    /// rounds the stock price up, and the power and the unit change round up too.
    function _twapPrice(ICLPool salePool, uint256 stockUnit, uint256 usdcUnit) private view returns (uint256) {
        uint32[] memory secondsAgos = new uint32[](2);
        secondsAgos[0] = TWAP_WINDOW;
        (int56[] memory cumulatives,) = salePool.observe(secondsAgos);
        int56 delta = cumulatives[1] - cumulatives[0];
        int56 meanTick = delta / int56(uint56(TWAP_WINDOW));
        if (delta < 0 && delta % int56(uint56(TWAP_WINDOW)) != 0) meanTick--;
        // USDC units per stock unit = 1.0001^(-meanTick).
        return Math.mulDiv(_tickPowerRayUp(-int256(meanTick)), 1e18 * stockUnit, RAY * usdcUnit, Math.Rounding.Ceil);
    }

    /// 1.0001^tick with 27 decimals, never below the exact value: a positive power rounds up at each step; a
    /// negative one divides by the positive power rounded down, and rounds the division up.
    function _tickPowerRayUp(int256 tick) private pure returns (uint256) {
        if (tick >= 0) return _powerRay(uint256(tick), Math.Rounding.Ceil);
        return Math.mulDiv(RAY, RAY, _powerRay(uint256(-tick), Math.Rounding.Floor), Math.Rounding.Ceil);
    }

    /// 1.0001^exponent with 27 decimals by repeated squaring, each step rounded by `rounding`.
    function _powerRay(uint256 exponent, Math.Rounding rounding) private pure returns (uint256 result) {
        uint256 base = 1.0001e27;
        result = RAY;
        while (exponent != 0) {
            if (exponent & 1 == 1) result = Math.mulDiv(result, base, RAY, rounding);
            exponent >>= 1;
            if (exponent != 0) base = Math.mulDiv(base, base, RAY, rounding);
        }
    }

    /// The stock that raises `need` USDC at the floor price: need / (1 - band) at the reference, rounded up.
    function _withdrawFor(LoanReads memory reads, uint256 need) private pure returns (uint256) {
        return Math.mulDiv(need, reads.stockUnit * 1e18, reads.floorPrice * reads.usdcUnit, Math.Rounding.Ceil);
    }

    /// The largest repay whose full withdrawal fits in `stockLimit`. The need is rounded down first, so the
    /// slice for it, rounded up, still fits.
    function _repayLimit(LoanReads memory reads, uint256 stockLimit, uint256 needPerRepayBps)
        private
        pure
        returns (uint256)
    {
        uint256 needLimit = Math.mulDiv(stockLimit, reads.floorPrice * reads.usdcUnit, reads.stockUnit * 1e18);
        return needLimit * BPS / needPerRepayBps;
    }

    /// The repay that brings the health factor to `target`, counting the slice it withdraws for the need that
    /// repay brings: repay + fee + the tip of `_tip`. The tip is linear in the repay on four stretches (X% under
    /// minTip / X%, then minTip, then the share, then the ceiling) and continuous, so the first stretch whose
    /// solution lies inside it holds the answer. type(uint256).max when no repay can reach the target.
    function _repayToTarget(LoanReads memory reads, uint256 target, bool zeroTip) private view returns (uint256) {
        uint256 repayAndFeeBps = BPS + _feeBps();
        if (zeroTip) return _repayToTargetWith(reads, target, repayAndFeeBps, 0);
        uint256 repay = _repayToTargetWith(reads, target, repayAndFeeBps + TIP_MAX_BPS, 0);
        uint256 minimumTip = minTip;
        if (repay <= minimumTip * BPS / TIP_MAX_BPS) return repay;
        repay = _repayToTargetWith(reads, target, repayAndFeeBps, minimumTip);
        if (repay <= minimumTip * BPS / TIP_SHARE_BPS) return repay;
        repay = _repayToTargetWith(reads, target, repayAndFeeBps + TIP_SHARE_BPS, 0);
        if (repay <= TIP_CEILING * BPS / TIP_SHARE_BPS) return repay;
        return _repayToTargetWith(reads, target, repayAndFeeBps, TIP_CEILING);
    }

    /// The repay that brings the health factor to `target` when the need is repay x needPerRepayBps / BPS +
    /// fixedNeed. Each USDC unit of need withdraws stock at the floor price, which Aave values at the oracle:
    /// it lowers the weighted collateral by factor x (oracle price / floor price) of its value. Each USDC unit
    /// repaid lowers the debt by its value.
    function _repayToTargetWith(LoanReads memory reads, uint256 target, uint256 needPerRepayBps, uint256 fixedNeed)
        private
        pure
        returns (uint256)
    {
        uint256 targetDebt = Math.mulDiv(target, reads.debtValueRay, 1e27);
        uint256 weighted = reads.weighted * 1e14;
        if (weighted >= targetDebt) return 0;
        uint256 lostPerNeed = Math.mulDiv(
            reads.stockFactor * 1e14 * reads.stockPrice, 1e18, reads.floorPrice * reads.usdcPrice, Math.Rounding.Ceil
        );
        uint256 lostPerRepay = Math.mulDiv(lostPerNeed, needPerRepayBps, BPS, Math.Rounding.Ceil);
        if (lostPerRepay >= target) return type(uint256).max;
        uint256 usdcValue = reads.usdcPrice * 1e18 / reads.usdcUnit;
        return
            Math.ceilDiv(
                targetDebt - weighted + fixedNeed * usdcValue * lostPerNeed, usdcValue * (target - lostPerRepay)
            );
    }

    /// Health factor from the spoke's reads after repaying `repay` USDC and withdrawing `slice` stock.
    function _healthFactorAfter(LoanReads memory reads, uint256 repay, uint256 slice) private pure returns (uint256) {
        uint256 sliceWeighted = reads.stockFactor * slice * reads.stockPrice * 1e18 / reads.stockUnit;
        uint256 weighted = reads.weighted > sliceWeighted ? reads.weighted - sliceWeighted : 0;
        uint256 repaidRay = repay * (reads.usdcPrice * 1e18 / reads.usdcUnit) * 1e27;
        if (repaidRay >= reads.debtValueRay) return type(uint256).max;
        return Math.mulDiv(weighted * 1e14, 1e27, reads.debtValueRay - repaidRay);
    }

    /// The tip before the zero-tip request: min(max(share x repay, minimum tip), ceiling, TIP_MAX_BPS x repay).
    function _tip(uint256 repay) private view returns (uint256) {
        uint256 tip = Math.max(repay * TIP_SHARE_BPS / BPS, minTip);
        return Math.min(Math.min(tip, TIP_CEILING), repay * TIP_MAX_BPS / BPS);
    }

    /// The tip of a call the caller cut under the guard's own repay and the budget left: the share, with no minimum tip, so many small
    /// calls cost the borrower no more than one call of their sum. min(share x repay, ceiling); the share is under
    /// TIP_MAX_BPS x repay, so that bound holds too.
    /// TIP_SHARE_BPS and TIP_MAX_BPS are constants, with no setter and no constructor input
    /// (test_tipShare_isNotAboveTipX).
    function _cutTip(uint256 repay) private pure returns (uint256) {
        return Math.min(repay * TIP_SHARE_BPS / BPS, TIP_CEILING);
    }

    /// The fee rate in bps. Every fee read goes through here.
    function _feeBps() private view returns (uint256) {
        return feeBps;
    }

    /// Each stock pool must pair USDC (token0) with that reserve's stock (token1).
    function _checkPools(ISpokeLoan loan, address[9] memory pools_) private view {
        for (uint256 r; r <= LAST_STOCK_RESERVE; r++) {
            if (r == USDC_RESERVE) {
                if (pools_[r] != address(0)) revert WrongPool(r);
                continue;
            }
            ICLPool p = ICLPool(pools_[r]);
            if (address(p) == address(0) || p.token0() != address(usdc) || p.token1() != loan.getReserve(r).underlying)
            {
                revert WrongPool(r);
            }
        }
    }

    function _loan() private view returns (ISpokeLoan) {
        return ISpokeLoan(address(spoke));
    }

    /// Aave's signed calls are public, so anyone who sees a signature can send it to Aave first and use up its
    /// nonce. When Aave refuses a signature this guard has not processed before, the call still succeeds only
    /// if Aave already used that signature's nonce and the state it asks for holds. Otherwise (for example an
    /// expired or forged signature) Aave's error is passed on, the whole call reverts and the nonce stays free.
    /// The checks before this call keep the signature the caller's own.
    function _approveManagers(SetUserPositionManagers calldata managers, bytes calldata signature) private {
        _markUsed(address(spoke), managers.nonce);
        try spoke.setUserPositionManagersWithSig(managers, signature) {}
        catch (bytes memory reason) {
            bool done = _nonceUsed(spoke.nonces(msg.sender, uint192(managers.nonce >> 64)), managers.nonce)
                && spoke.isPositionManager(msg.sender, giver) && spoke.isPositionManager(msg.sender, address(taker));
            if (!done) _revertWith(reason);
        }
    }

    /// As `_approveManagers`, for a Taker withdraw permit: Aave used its nonce and the allowance cap equals the
    /// permit's amount.
    function _approveWithdraw(WithdrawPermit calldata permit, bytes calldata signature) private {
        _markUsed(address(taker), permit.nonce);
        try taker.approveWithdrawWithSig(permit, signature) {}
        catch (bytes memory reason) {
            bool done = _nonceUsed(taker.nonces(msg.sender, uint192(permit.nonce >> 64)), permit.nonce)
                && taker.withdrawAllowance(address(spoke), permit.reserveId, msg.sender, address(this)) == permit.amount;
            if (!done) _revertWith(reason);
        }
    }

    /// Aave's keyed nonce: `nonces(owner, key)` reads key << 64 plus the count used on that key, and a
    /// signature's nonce carries its key in the top 192 bits. So Aave used `nonce` when the read is above it.
    function _nonceUsed(uint256 nextNonce, uint256 nonce) private pure returns (bool) {
        return nextNonce > nonce;
    }

    /// A signature is processed once: sent again through the guard, it reverts, even when the state it asks
    /// for still holds.
    function _markUsed(address aaveContract, uint256 nonce) private {
        if (_used[msg.sender][aaveContract][nonce]) revert SignatureUsed();
        _used[msg.sender][aaveContract][nonce] = true;
    }

    function _revertWith(bytes memory reason) private pure {
        assembly ("memory-safe") {
            revert(add(reason, 32), mload(reason))
        }
    }

    /// The managers signature must approve exactly the Giver and the Taker, so it can never give the guard
    /// or anyone else borrow rights.
    function _checkManagers(SetUserPositionManagers calldata managers) private view {
        if (managers.updates.length != 2) revert WrongPositionManagers();
        address first = managers.updates[0].positionManager;
        address second = managers.updates[1].positionManager;
        bool giverAndTaker =
            (first == giver && second == address(taker)) || (first == address(taker) && second == giver);
        if (!giverAndTaker || !managers.updates[0].approve || !managers.updates[1].approve) {
            revert WrongPositionManagers();
        }
    }

    /// The permit must be the caller's own, on this spoke, for the given stock, and name the guard.
    function _checkPermit(WithdrawPermit calldata permit, uint256 stock) private view {
        if (permit.owner != msg.sender) revert NotYourSignature();
        if (permit.spoke != address(spoke) || permit.spender != address(this) || permit.reserveId != stock) {
            revert WrongPermit();
        }
    }

    function _checkRule(uint256 trigger, uint256 target) private pure {
        if (trigger < MIN_TRIGGER || trigger > MAX_TRIGGER) revert BadTrigger(trigger);
        if (target < trigger + MIN_TARGET_ABOVE_TRIGGER || target > MAX_TARGET) revert BadTarget(trigger, target);
    }
}
