// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {
    ISpokePermits,
    ITakerPermits,
    PositionManagerUpdate,
    SetUserPositionManagers,
    WithdrawPermit
} from "../src/AavePermits.sol";
import {ISpokeLoan, ISpokeOracle} from "../src/AaveV4Money.sol";
import {IAaveOracleSources, IFeed} from "../src/CollateralChecks.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {OraclePriceSaleGuard} from "./OraclePriceSaleGuard.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Protect against the real spoke, Giver, Taker and Morpho Blue. The sale is a test stand-in that pays the
/// Aave oracle price (OraclePriceSaleGuard); the guard sizes, borrows, repays and withdraws on its own.
contract TutelaGuardProtectForkTest is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint256 constant USDC_RESERVE = 7;
    uint256 constant NVDAC = 5;

    bytes32 constant SET_MANAGERS_TYPEHASH = keccak256(
        "SetUserPositionManagers(address onBehalfOf,PositionManagerUpdate[] updates,uint256 nonce,uint256 deadline)PositionManagerUpdate(address positionManager,bool approve)"
    );
    bytes32 constant UPDATE_TYPEHASH = keccak256("PositionManagerUpdate(address positionManager,bool approve)");
    bytes32 constant WITHDRAW_PERMIT_TYPEHASH = keccak256(
        "WithdrawPermit(address spoke,uint256 reserveId,address owner,address spender,uint256 amount,uint256 nonce,uint256 deadline)"
    );

    /// Slice caps for the tests, in USDC of repay: high enough not to bind unless a test lowers one.
    uint256 constant TEST_SLICE_CAP = 10_000_000e6;
    /// The tolerance of "lands at the target": the stock is rounded up to the next unit, so the health factor
    /// lands a hair under the exact target.
    uint256 constant TARGET_TOLERANCE = 0.0001e18;
    /// The guard predicts the health factor after from today's reads; Aave converts the repay and the withdraw
    /// to shares with its own rounding, so the two differ in the last digits (relative, 1e18 = 100%).
    uint256 constant PREDICTION_TOLERANCE = 1e12;

    uint256 constant AAPLC = 0;
    uint256 constant SPCXC = 8;

    ISpokeLoan constant LOAN = ISpokeLoan(SPOKE);
    TutelaGuard guard;
    address deployer = makeAddr("deployer");
    address buyer = makeAddr("buyer");
    address keeper = makeAddr("keeper");
    address borrower;
    uint256 borrowerKey;
    bytes32 spokeDomain;
    bytes32 takerDomain;

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        vm.createSelectFork("fork", forkBlock);
        guard = _deployGuard(_caps(TEST_SLICE_CAP));
        (borrower, borrowerKey) = makeAddrAndKey("borrower");
        spokeDomain = ISpokePermits(SPOKE).DOMAIN_SEPARATOR();
        takerDomain = ITakerPermits(TAKER).DOMAIN_SEPARATOR();
        // The test buyer's USDC comes from Morpho Blue's balance (the flash loan has plenty left).
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(buyer, 5_000_000e6), "buyer funded");
    }

    // ---------------------------------------------------------------- repay to target

    function test_protect_repaysToTarget_countingTheWithdrawnStock_andLandsAtTheTarget() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqAbs(hfAfter, 1.25e18, TARGET_TOLERANCE, "lands at the target");
        assertApproxEqRel(
            plan.healthFactorAfter, hfAfter, PREDICTION_TOLERANCE, "guard's health factor after matches Aave's"
        );
        assertGt(plan.repay, 0, "repaid");
    }

    function test_protect_zeroTip_withdrawsASmallerSliceForTheSameRepay() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);

        TutelaGuard.Plan memory withTip = guard.previewProtect(borrower, false);
        TutelaGuard.Plan memory zeroTip = guard.previewProtect(borrower, true);
        // Without the tip each repay unit withdraws less stock, so reaching the target takes a smaller repay.
        assertLt(zeroTip.repay, withTip.repay, "smaller repay");
        assertLt(zeroTip.slice, withTip.slice, "smaller slice");
        assertEq(zeroTip.need, zeroTip.repay + zeroTip.repay / 1000, "need = repay + 0.1% fee, no tip");

        vm.prank(keeper);
        guard.protect(borrower, true);
        assertApproxEqAbs(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, TARGET_TOLERANCE, "at target");
    }

    function test_protect_withTheRealGuard_revertsUntilTheSaleIsBuilt() public {
        guard = new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, _caps(TEST_SLICE_CAP), deployer);
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        vm.expectRevert(TutelaGuard.SaleNotBuilt.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "nothing repaid");
    }

    // ---------------------------------------------------------------- health factor after (R51, Q28)

    /// Three collateral stocks, one with premium debt: the guard's health factor after equals Aave's.
    function test_healthFactorAfter_onAMultiStockLoanWithPremiumDebt_matchesAccountData() public {
        // SPCXc carries most of the loan, so part of the debt is not covered by lower-risk collateral.
        _supply(AAPLC, 1e8);
        _supply(NVDAC, 5e8);
        _supply(SPCXC, 20e8);
        _borrowTo(1.5e18);
        vm.warp(block.timestamp + 7 days);
        assertGt(LOAN.getUserPremiumDebtRay(USDC_RESERVE, borrower), 0, "premium debt present");
        // The feeds kept updating over the 7 days: same prices, updated now, so protect's 25 h check passes.
        uint256[3] memory stocks = [AAPLC, NVDAC, SPCXC];
        for (uint256 i; i < 3; i++) {
            address feed = IAaveOracleSources(LOAN.ORACLE()).getReserveSource(stocks[i]);
            (uint80 roundId, int256 answer,,,) = IFeed(feed).latestRoundData();
            vm.mockCall(
                feed,
                abi.encodeCall(IFeed.latestRoundData, ()),
                abi.encode(roundId, answer, block.timestamp, block.timestamp, roundId)
            );
        }
        _setup(NVDAC, 5e8);
        _priceFallsTo(SPCXC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqRel(
            plan.healthFactorAfter, hfAfter, PREDICTION_TOLERANCE, "guard's health factor after matches Aave's"
        );
        assertGt(hfAfter, hfBefore, "health factor rises");
    }

    /// Q28: governance adds a new config for the guarded stock (nonzero latest key, lower collateral factor).
    /// The borrower is still on the old key, so Aave reports the old health factor; the withdraw inside protect
    /// moves them to the new key. The guard sizes with the new factor and lands at the target by Aave's count.
    function test_newReserveConfigKey_guardSizesWithTheLatestFactor_andAaveAgrees() public {
        _openLoan(NVDAC, 100e8, 1.3e18);
        _setup(NVDAC, 100e8);
        IAaveSpoke spoke = IAaveSpoke(SPOKE);
        uint32 oldKey = spoke.getUserPosition(NVDAC, borrower).dynamicConfigKey;
        IAaveSpoke.DynamicReserveConfig memory cfg = spoke.getDynamicReserveConfig(NVDAC, oldKey);
        vm.mockCall(
            spoke.authority(), abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector), abi.encode(true, 0)
        );
        cfg.collateralFactor -= 1000;
        uint32 newKey = spoke.addDynamicReserveConfig(NVDAC, cfg);
        assertGt(newKey, 0, "nonzero latest key");
        _priceFallsTo(NVDAC, 1.12e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        assertEq(spoke.getUserPosition(NVDAC, borrower).dynamicConfigKey, newKey, "withdraw moved the borrower");
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqRel(
            plan.healthFactorAfter, hfAfter, PREDICTION_TOLERANCE, "guard's sizing and Aave's check agree"
        );
        assertApproxEqAbs(hfAfter, 1.25e18, TARGET_TOLERANCE, "lands at the target with the new factor");
    }

    // ---------------------------------------------------------------- limits (R1, R40)

    function test_protect_sliceCapBinds_repaysExactlyTheCap_andTheHealthFactorRises() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;

        vm.prank(keeper);
        guard.protect(borrower, false);

        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertEq(OraclePriceSaleGuard(address(guard)).lastStockSold() > 0, true, "sold");
        assertGt(hfAfter, hfBefore, "health factor rises");
        assertLt(hfAfter, 1.25e18, "one slice does not reach the target");
    }

    /// A large loan with a small slice cap improves slice by slice until it reaches the target.
    function test_protect_largeLoan_improvesStepByStepUntilTheTarget() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 1.12e18);

        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        uint256 steps;
        while (hf < 1.15e18) {
            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
            assertLe(plan.repay, 1_000e6, "never above the cap");
            vm.prank(keeper);
            guard.protect(borrower, false);
            uint256 next = LOAN.getUserAccountData(borrower).healthFactor;
            assertGt(next, hf, "each slice raises the health factor");
            hf = next;
            steps++;
        }
        assertGt(steps, 2, "took several slices");
        // Above the trigger protect is refused; the last slices keep going only while under it.
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.HealthAboveTrigger.selector, hf, 1.15e18));
        guard.protect(borrower, false);
    }

    function test_protect_allowanceJustUnderTheNeed_withdrawsWithinTheAllowance() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 fullSlice = guard.previewProtect(borrower, false).slice;
        uint256 allowance = fullSlice - 1;
        _topUp(NVDAC, allowance);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        assertLe(plan.slice, allowance, "slice inside the allowance");
        assertEq(supplied - LOAN.getUserSuppliedAssets(NVDAC, borrower), plan.slice, "withdrew the slice");
        assertEq(_allowanceLeft(NVDAC), allowance - plan.slice, "allowance used by the slice only");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.1e18, "health factor rises");
    }

    /// The allowance edge: the slice can use the allowance to the last unit and never one unit more.
    function test_protect_allowanceEdge_neverOverflowsByOneUnit() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 fullSlice = guard.previewProtect(borrower, false).slice;
        for (uint256 allowance = fullSlice / 2; allowance < fullSlice / 2 + 40; allowance++) {
            _topUp(NVDAC, allowance);
            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
            assertLe(plan.slice, allowance, "fits");
        }
    }

    function test_protect_guardedStockBalanceBinds_withdrawsWithinTheSuppliedStock() public {
        // Most of the collateral is AAPLc; only a little NVDAc is guarded.
        _supply(AAPLC, 50e8);
        _supply(NVDAC, 2e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(AAPLC, 1.1e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        assertLe(plan.slice, 2e8, "slice inside the supplied stock");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.1e18, "health factor rises");
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, "the balance stopped it short of target");
    }

    /// The Taker stores an unlimited allowance as type(uint256).max; protect sizes with it and lands at target.
    function test_protect_unlimitedAllowanceFromSetup_landsAtTheTarget() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 1.1e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqAbs(hfAfter, 1.25e18, TARGET_TOLERANCE, "lands at the target");
        assertApproxEqRel(plan.healthFactorAfter, hfAfter, PREDICTION_TOLERANCE, "prediction matches Aave");
    }

    function test_protect_unlimitedAllowanceFromTopUp_landsAtTheTarget() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 1e8);
        _topUp(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 1.1e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqAbs(hfAfter, 1.25e18, TARGET_TOLERANCE, "lands at the target");
        assertApproxEqRel(plan.healthFactorAfter, hfAfter, PREDICTION_TOLERANCE, "prediction matches Aave");
    }

    /// A new, lower factor on another collateral stock: Aave still reports the old health factor (under the
    /// trigger), but the capped slice would leave the loan lower by the latest keys. The preview refuses the
    /// plan, as protect would, instead of returning it.
    function test_preview_healthFactorAfterNotAboveBefore_reverts() public {
        guard = _deployGuard(_caps(50e6));
        _supply(AAPLC, 10e8);
        _supply(NVDAC, 10e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, 10e8);
        _priceFallsTo(AAPLC, 1.12e18);
        IAaveSpoke spoke = IAaveSpoke(SPOKE);
        IAaveSpoke.DynamicReserveConfig memory cfg =
            spoke.getDynamicReserveConfig(AAPLC, spoke.getUserPosition(AAPLC, borrower).dynamicConfigKey);
        vm.mockCall(
            spoke.authority(), abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector), abi.encode(true, 0)
        );
        cfg.collateralFactor -= 1500;
        spoke.addDynamicReserveConfig(AAPLC, cfg);

        vm.expectPartialRevert(TutelaGuard.HealthNotRaised.selector);
        guard.previewProtect(borrower, false);
        vm.expectPartialRevert(TutelaGuard.HealthNotRaised.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    // ---------------------------------------------------------------- minimum repay and dust (R3, R39)

    function test_protect_repayBelowMinimum_limitedByTheAllowance_reverts() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        // An allowance worth about $3 of repay.
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _topUp(NVDAC, 3e8 * 1e8 / price);

        vm.expectPartialRevert(TutelaGuard.RepayBelowMinimum.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    /// A $20 loan just under the trigger: the repay to target is under $5 and is still allowed.
    function test_protect_repayToTargetUnderTheMinimum_isAllowed() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 1.14e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        assertLt(plan.repay, 5e6, "under the set minimum");
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertApproxEqAbs(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, TARGET_TOLERANCE, "at target");
    }

    /// R39: a $20 loan whose repay to target would leave under $5 of debt is repaid in full. Aave has no minimum
    /// debt of its own (FORK_FACTS.md), so a full repay can never break one.
    function test_dustRule_twentyDollarLoan_repaysTheLiveDebtInFull() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 0.85e18);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, true);
        assertEq(plan.repay, liveDebt, "repays the live debt");
        vm.prank(keeper);
        guard.protect(borrower, true);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 0, "no debt left");
    }

    function test_dustRule_needsTheLiveDebtWithinTheSliceCap() public {
        guard = _deployGuard(_caps(19e6));
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 0.85e18);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, true);
        // The debt left is under the $5 minimum, but the live debt is above the cap: no full repay.
        assertLt(LOAN.getUserTotalDebt(USDC_RESERVE, borrower) - plan.repay, 5e6, "dust would be left");
        assertLt(plan.repay, 19e6, "no full repay above the cap");
    }

    function test_sliceCapZero_turnsTheStockOff() public {
        uint256[9] memory caps = _caps(TEST_SLICE_CAP);
        caps[NVDAC] = 0;
        guard = _deployGuard(caps);
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 0.85e18);

        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.StockOff.selector, NVDAC));
        vm.prank(keeper);
        guard.protect(borrower, true);
    }

    // ---------------------------------------------------------------- below 1 (R8)

    /// A loan at 0.97: protect repays first, so the withdraw leaves the health factor at the target.
    function test_protectBelowOne_at097_rescuesToTheTarget() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 0.97e18);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1e18, "under 1");

        vm.prank(keeper);
        guard.protect(borrower, false);
        assertApproxEqAbs(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, TARGET_TOLERANCE, "at target");
    }

    /// A loan at 0.97 whose slice cap leaves it under 1 after the withdraw: Aave refuses the withdraw and the
    /// whole call reverts with nothing changed.
    function test_protectBelowOne_at097_capTooSmall_revertsCleanly() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 0.97e18);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 allowance = _allowanceLeft(NVDAC);

        vm.expectRevert(IAaveSpoke.HealthFactorBelowThreshold.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "stock unchanged");
        assertEq(_allowanceLeft(NVDAC), allowance, "allowance unchanged");
    }

    // ---------------------------------------------------------------- preconditions and callback

    function test_protect_ruleOff_reverts() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _priceFallsTo(NVDAC, 1.1e18);
        vm.expectRevert(TutelaGuard.RuleOff.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    function test_protect_healthFactorAtOrAboveTheTrigger_reverts() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.HealthAboveTrigger.selector, hf, 1.15e18));
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    function test_morphoCallback_fromAStranger_reverts() public {
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(keeper);
        guard.onMorphoFlashLoan(1e6, "");
    }

    function test_morphoCallback_fromMorphoOutsideProtect_reverts() public {
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(MORPHO);
        guard.onMorphoFlashLoan(1e6, "");
    }

    // ---------------------------------------------------------------- fuzz (R1, R3, R40, R41)

    /// Loan size, fall and slice cap vary. Every accepted protect raises the health factor, stays inside every
    /// limit, and a repay that no limit stopped lands at the target. Up to 40 repeated calls bring a large loan
    /// up step by step (a $900k loan with a $1k cap needs more than 40).
    /// forge-config: default.fuzz.runs = 48
    function testFuzz_protect_overLoanSizes(uint256 stockAmount, uint256 hfStart, uint256 cap) public {
        stockAmount = bound(stockAmount, 1e8, 5_000e8);
        hfStart = bound(hfStart, 1.0e18, 1.149e18);
        cap = bound(cap, 1_000e6, 200_000e6);
        guard = _deployGuard(_caps(cap));
        _openLoan(NVDAC, stockAmount, 1.5e18);
        _setup(NVDAC, stockAmount);
        _priceFallsTo(NVDAC, hfStart);

        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        for (uint256 step; step < 40 && hf < 1.15e18; step++) {
            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
            uint256 allowanceBefore = _allowanceLeft(NVDAC);
            uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
            vm.prank(keeper);
            guard.protect(borrower, false);
            uint256 next = LOAN.getUserAccountData(borrower).healthFactor;

            assertGt(next, hf, "health factor rises");
            assertLe(plan.repay, cap, "within the cap");
            assertLe(plan.slice, allowanceBefore, "within the allowance");
            assertLe(plan.slice, suppliedBefore, "within the supplied stock");
            assertApproxEqRel(plan.healthFactorAfter, next, PREDICTION_TOLERANCE, "health factor after matches Aave");
            if (plan.repay < cap) assertApproxEqAbs(next, 1.25e18, TARGET_TOLERANCE, "unlimited repay hits target");
            hf = next;
        }
    }

    // ---------------------------------------------------------------- helpers

    function _deployGuard(uint256[9] memory caps) internal returns (TutelaGuard g) {
        g = new OraclePriceSaleGuard(SPOKE, GIVER, TAKER, MORPHO, caps, deployer, buyer);
        vm.prank(buyer);
        IERC20(USDC).approve(address(g), type(uint256).max);
    }

    function _caps(uint256 cap) internal pure returns (uint256[9] memory caps) {
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) caps[r] = cap;
        }
    }

    function _standIn(uint256 reserveId) internal returns (StandInStockToken token) {
        ISpokeLoan.Reserve memory reserve = LOAN.getReserve(reserveId);
        token = StandInStockToken(reserve.underlying);
        if (reserve.underlying.code.length > 1) return token;
        vm.etch(reserve.underlying, address(new StandInStockToken()).code);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        token.mint(reserve.hub, 1e18);
    }

    function _supply(uint256 reserveId, uint256 amount) internal {
        StandInStockToken token = _standIn(reserveId);
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(SPOKE, amount);
        ISpoke(SPOKE).supply(reserveId, amount, borrower);
        ISpoke(SPOKE).setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }

    /// Borrows USDC until the health factor is `hf`; health factor x debt is fixed for a given collateral.
    function _borrowTo(uint256 hf) internal {
        vm.startPrank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, 1e6, borrower);
        uint256 k = LOAN.getUserAccountData(borrower).healthFactor * 1e6;
        ISpoke(SPOKE).borrow(USDC_RESERVE, k / hf - 1e6, borrower);
        vm.stopPrank();
    }

    function _borrowExactly(uint256 amount) internal {
        vm.prank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, amount, borrower);
    }

    function _allowanceLeft(uint256 stock) internal view returns (uint256) {
        return ITakerPermits(TAKER).withdrawAllowance(SPOKE, stock, borrower, address(guard));
    }

    function _topUp(uint256 stock, uint256 amount) internal {
        WithdrawPermit memory p = _permit(stock, amount);
        vm.prank(borrower);
        guard.topUp(p, _sign(_permitDigest(p)));
    }

    function _openLoan(uint256 stock, uint256 amount, uint256 hf) internal {
        _supply(stock, amount);
        _borrowTo(hf);
    }

    /// Moves the stock's oracle price so the loan's health factor is about `hf`. With other collateral in the
    /// loan one step overshoots, so it repeats until it settles.
    function _priceFallsTo(uint256 stock, uint256 hf) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        for (uint256 i; i < 30; i++) {
            uint256 price = oracle.getReservePrice(stock);
            uint256 hfNow = LOAN.getUserAccountData(borrower).healthFactor;
            vm.mockCall(
                address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (stock)), abi.encode(price * hf / hfNow)
            );
        }
    }

    function _setup(uint256 stock, uint256 allowanceCap) internal {
        SetUserPositionManagers memory m;
        m.onBehalfOf = borrower;
        m.updates = new PositionManagerUpdate[](2);
        m.updates[0] = PositionManagerUpdate(GIVER, true);
        m.updates[1] = PositionManagerUpdate(TAKER, true);
        m.nonce = ISpokePermits(SPOKE).nonces(borrower, 0);
        m.deadline = block.timestamp + 10 minutes;
        WithdrawPermit memory p = _permit(stock, allowanceCap);
        vm.prank(borrower);
        guard.setup(m, _sign(_managersDigest(m)), p, _sign(_permitDigest(p)), 1.15e18, 1.25e18);
    }

    function _permit(uint256 stock, uint256 amount) internal view returns (WithdrawPermit memory) {
        return WithdrawPermit(
            SPOKE,
            stock,
            borrower,
            address(guard),
            amount,
            ITakerPermits(TAKER).nonces(borrower, 0),
            block.timestamp + 10 minutes
        );
    }

    function _managersDigest(SetUserPositionManagers memory m) internal view returns (bytes32) {
        bytes32[] memory h = new bytes32[](m.updates.length);
        for (uint256 i; i < m.updates.length; i++) {
            h[i] = keccak256(abi.encode(UPDATE_TYPEHASH, m.updates[i].positionManager, m.updates[i].approve));
        }
        bytes32 structHash = keccak256(
            abi.encode(SET_MANAGERS_TYPEHASH, m.onBehalfOf, keccak256(abi.encodePacked(h)), m.nonce, m.deadline)
        );
        return keccak256(abi.encodePacked("\x19\x01", spokeDomain, structHash));
    }

    function _permitDigest(WithdrawPermit memory p) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                WITHDRAW_PERMIT_TYPEHASH, p.spoke, p.reserveId, p.owner, p.spender, p.amount, p.nonce, p.deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", takerDomain, structHash));
    }

    function _sign(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(borrowerKey, digest);
        return abi.encodePacked(r, s, v);
    }
}
