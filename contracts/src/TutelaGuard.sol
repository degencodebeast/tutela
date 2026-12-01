// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {ISpokePermits, ITakerPermits, SetUserPositionManagers, WithdrawPermit} from "./AavePermits.sol";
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
/// guard computes every size from live Aave reads; the caller passes only the borrower and a zero-tip flag.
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

    /// One protect, as the guard sizes it. USDC amounts have 6 decimals; health factors have 18.
    struct Plan {
        address borrower;
        uint256 stock;
        uint256 repay;
        /// The USDC the sale must raise: repay + fee + tip.
        uint256 need;
        /// The guarded stock withdrawn: the need at the reference price, widened by the band, rounded up.
        uint256 slice;
        uint256 healthFactorBefore;
        /// From the spoke's reads after this repay and this full withdrawal, before any stock goes back.
        uint256 healthFactorAfter;
    }

    /// The loan as the spoke counts it, with each collateral weighted by its reserve's latest collateral factor.
    struct LoanReads {
        /// Sum of collateral factor (bps) x value. Value = amount x price x 10^(18 - decimals); 1e26 is 1 USD.
        uint256 weighted;
        /// Sum of debt (drawn + premium, in ray) x price x 10^(18 - decimals).
        uint256 debtValueRay;
        /// USDC debt, drawn + premium, as the spoke reports it (rounded up).
        uint256 liveDebt;
        /// Guarded stock supplied.
        uint256 supplied;
        /// Latest collateral factor of the guarded stock (bps); 0 when the stock is not collateral.
        uint256 stockFactor;
        uint256 stockPrice;
        uint256 usdcPrice;
        uint256 stockUnit;
        uint256 usdcUnit;
    }

    uint256 public constant MIN_TRIGGER = 1.12e18;
    uint256 public constant MAX_TRIGGER = 1.35e18;
    uint256 public constant MIN_TARGET_ABOVE_TRIGGER = 0.05e18;
    uint256 public constant MAX_TARGET = 1.6e18;

    /// Tutela's fee: 0.1% of the repay (spec 4.4). Protect counts it in the need.
    uint256 public constant FEE_BPS = 10;
    /// The tip is never above this share of the repay (X; start 2%). The allowance and balance limits size the
    /// tip at this share, so the full withdrawal always fits inside them.
    uint256 public constant TIP_MAX_BPS = 200;
    /// The effective band never exceeds this.
    uint256 public constant BAND_CEILING_BPS = 250;
    /// The set minimum repay (start $5). The minimum repay of one protect is the lower of this and the live debt.
    uint256 public constant MIN_REPAY = 5e6;

    /// PLACEHOLDER until the floor and the real effective band replace it: the slice is sized with the band
    /// ceiling at the Aave oracle price.
    uint256 private constant PLACEHOLDER_BAND_BPS = BAND_CEILING_BPS;
    uint256 private constant BPS = 10_000;

    /// Reserve ids on the Coinbase Stocks spoke: 0 to 6 and 8 are stocks, 7 is USDC.
    uint256 private constant USDC_RESERVE = 7;
    uint256 private constant LAST_STOCK_RESERVE = 8;

    ISpokePermits public immutable spoke;
    address public immutable giver;
    ITakerPermits public immutable taker;
    IMorphoFlashLoan public immutable morpho;
    IERC20 public immutable usdc;

    /// Per stock reserve, the largest repay of one protect, in USDC. A cap of 0 turns that stock off.
    uint256[9] private _sliceCaps;
    mapping(address borrower => Rule) private _rules;
    /// Aave signatures this guard already processed. An Aave nonce is unique per borrower and per signing
    /// contract (the spoke or the Taker), so the three keys name one signature.
    mapping(address borrower => mapping(address aaveContract => mapping(uint256 nonce => bool))) private _used;

    event RuleSet(address indexed borrower, uint256 guardedStock, uint256 trigger, uint256 target);
    event Revoked(address indexed borrower, uint256 guardedStock);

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
    error SaleNotBuilt();

    /// @param sliceCaps_ Slice cap per reserve id, in USDC; the USDC reserve's entry must be 0.
    constructor(
        address spoke_,
        address giver_,
        address taker_,
        address morpho_,
        uint256[9] memory sliceCaps_,
        address owner_
    ) Ownable(owner_) {
        if (sliceCaps_[USDC_RESERVE] != 0) revert NotAStock(USDC_RESERVE);
        spoke = ISpokePermits(spoke_);
        giver = giver_;
        taker = ITakerPermits(taker_);
        morpho = IMorphoFlashLoan(morpho_);
        usdc = IERC20(ISpokeLoan(spoke_).getReserve(USDC_RESERVE).underlying);
        _sliceCaps = sliceCaps_;
    }

    function sliceCap(uint256 reserveId) external view returns (uint256) {
        return _sliceCaps[reserveId];
    }

    function ruleOf(address borrower) external view returns (Rule memory) {
        return _rules[borrower];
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

    /// Repays part of the borrower's loan with a Morpho flash loan and withdraws the matching slice of the
    /// guarded stock through the Taker. Reverts unless the health factor rises.
    /// @param zeroTip The caller asks for no tip.
    function protect(address borrower, bool zeroTip) external nonReentrant {
        Plan memory plan = _plan(borrower, zeroTip);
        morpho.flashLoan(address(usdc), plan.repay, abi.encode(plan));
        uint256 healthFactorAfter = _loan().getUserAccountData(borrower).healthFactor;
        if (healthFactorAfter <= plan.healthFactorBefore) {
            revert HealthNotRaised(plan.healthFactorBefore, healthFactorAfter);
        }
    }

    /// The protect that would run now, or its revert.
    function previewProtect(address borrower, bool zeroTip) external view returns (Plan memory) {
        return _plan(borrower, zeroTip);
    }

    /// Morpho's flash-loan callback. Only Morpho, and only inside protect.
    function onMorphoFlashLoan(uint256 assets, bytes calldata data) external {
        if (msg.sender != address(morpho) || !_reentrancyGuardEntered()) revert NotMorpho();
        Plan memory plan = abi.decode(data, (Plan));
        usdc.forceApprove(giver, plan.repay);
        IGiver(giver).repayOnBehalfOf(address(spoke), USDC_RESERVE, plan.repay, plan.borrower);
        ITakerWithdraw(address(taker)).withdrawOnBehalfOf(address(spoke), plan.stock, plan.slice, plan.borrower);
        _sell(plan.stock, plan.slice, plan.need);
        usdc.forceApprove(address(morpho), assets);
    }

    /// Sells at most `maxStockIn` of the stock for exactly `need` USDC.
    function _sell(uint256, uint256, uint256) internal virtual {
        revert SaleNotBuilt();
    }

    /// Spec 4.4 order: limits sized with the tip at its maximum share (or 0 on request); repay with the dust
    /// rule; minimum repay; need; slice rounded up.
    function _plan(address borrower, bool zeroTip) private view returns (Plan memory plan) {
        Rule memory rule = _rules[borrower];
        if (!rule.active) revert RuleOff();
        CollateralChecks.check(_loan(), borrower, rule.guardedStock);
        plan.borrower = borrower;
        plan.stock = rule.guardedStock;
        plan.healthFactorBefore = _loan().getUserAccountData(borrower).healthFactor;
        if (plan.healthFactorBefore >= rule.trigger) revert HealthAboveTrigger(plan.healthFactorBefore, rule.trigger);
        uint256 cap = _sliceCaps[plan.stock];
        if (cap == 0) revert StockOff(plan.stock);

        LoanReads memory reads = _readLoan(borrower, plan.stock);
        uint256 needPerRepayBps = BPS + FEE_BPS + (zeroTip ? 0 : TIP_MAX_BPS);
        uint256 toTarget = _repayToTarget(reads, rule.target, needPerRepayBps);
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
        if (repay == 0 || (repay < minimumRepay && repay != toTarget && repay != reads.liveDebt)) {
            revert RepayBelowMinimum(repay, minimumRepay);
        }

        plan.repay = repay;
        plan.need = repay + repay * FEE_BPS / BPS + (zeroTip ? 0 : repay * TIP_MAX_BPS / BPS);
        plan.slice = _withdrawFor(reads, plan.need);
        plan.healthFactorAfter = _healthFactorAfter(reads, repay, plan.slice);
        if (plan.healthFactorAfter <= plan.healthFactorBefore) {
            revert HealthNotRaised(plan.healthFactorBefore, plan.healthFactorAfter);
        }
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
        (reads.stockPrice, reads.stockUnit) = _placeholderReferencePrice(loan, oracle, stock);
        (reads.usdcPrice, reads.usdcUnit) = _placeholderReferencePrice(loan, oracle, USDC_RESERVE);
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
            uint256 debtRay = uint256(loan.getUserPosition(r, borrower).drawnShares)
                * IHubDrawnIndex(reserve.hub).getAssetDrawnIndex(reserve.assetId)
                + loan.getUserPremiumDebtRay(r, borrower);
            reads.debtValueRay += debtRay * valuePerUnit;
        }
    }

    /// PLACEHOLDER_REFERENCE_PRICE: the Aave oracle price (8 decimals) and the token's unit. The floor reference
    /// replaces it for the slice.
    function _placeholderReferencePrice(ISpokeLoan loan, ISpokeOracle oracle, uint256 reserveId)
        private
        view
        returns (uint256 price, uint256 unit)
    {
        return (oracle.getReservePrice(reserveId), 10 ** loan.getReserve(reserveId).decimals);
    }

    /// The stock that raises `need` USDC at the reference price less the band: need / (1 - band), rounded up.
    function _withdrawFor(LoanReads memory reads, uint256 need) private pure returns (uint256) {
        return Math.mulDiv(
            need * reads.usdcPrice,
            reads.stockUnit * BPS,
            reads.stockPrice * reads.usdcUnit * (BPS - PLACEHOLDER_BAND_BPS),
            Math.Rounding.Ceil
        );
    }

    /// The largest repay whose full withdrawal fits in `stockLimit`. The need is rounded down first, so the
    /// slice for it, rounded up, still fits.
    function _repayLimit(LoanReads memory reads, uint256 stockLimit, uint256 needPerRepayBps)
        private
        pure
        returns (uint256)
    {
        uint256 needLimit = Math.mulDiv(
            stockLimit * reads.stockPrice,
            reads.usdcUnit * (BPS - PLACEHOLDER_BAND_BPS),
            reads.usdcPrice * reads.stockUnit * BPS
        );
        return needLimit * BPS / needPerRepayBps;
    }

    /// The repay that brings the health factor to `target`, counting the slice it withdraws. Each USDC unit
    /// repaid lowers the debt by its value and the weighted collateral by factor x need / (1 - band) of it.
    /// type(uint256).max when no repay can reach the target.
    function _repayToTarget(LoanReads memory reads, uint256 target, uint256 needPerRepayBps)
        private
        pure
        returns (uint256)
    {
        uint256 targetDebt = Math.mulDiv(target, reads.debtValueRay, 1e27);
        uint256 weighted = reads.weighted * 1e14;
        if (weighted >= targetDebt) return 0;
        uint256 lostPerRepay =
            Math.mulDiv(reads.stockFactor * 1e14, needPerRepayBps, BPS - PLACEHOLDER_BAND_BPS, Math.Rounding.Ceil);
        if (lostPerRepay >= target) return type(uint256).max;
        uint256 usdcValue = reads.usdcPrice * 1e18 / reads.usdcUnit;
        return Math.ceilDiv(targetDebt - weighted, usdcValue * (target - lostPerRepay));
    }

    /// Health factor from the spoke's reads after repaying `repay` USDC and withdrawing `slice` stock.
    function _healthFactorAfter(LoanReads memory reads, uint256 repay, uint256 slice) private pure returns (uint256) {
        uint256 sliceWeighted = reads.stockFactor * slice * reads.stockPrice * 1e18 / reads.stockUnit;
        uint256 weighted = reads.weighted > sliceWeighted ? reads.weighted - sliceWeighted : 0;
        uint256 repaidRay = repay * (reads.usdcPrice * 1e18 / reads.usdcUnit) * 1e27;
        if (repaidRay >= reads.debtValueRay) return type(uint256).max;
        return Math.mulDiv(weighted * 1e14, 1e27, reads.debtValueRay - repaidRay);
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
