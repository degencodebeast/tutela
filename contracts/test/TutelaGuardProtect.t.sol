// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {FloorPriceSaleGuard} from "./FloorPriceSaleGuard.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";
import {GuardFork} from "./GuardFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The guard's sizing against the real spoke, Giver, Taker and Morpho Blue. The sale is a test stand-in that
/// sells the whole slice for exactly the need, a sale exactly at the floor (FloorPriceSaleGuard), so the health
/// factor lands where the guard predicts. The real sale on the pools: TutelaGuardSale.t.sol.
contract TutelaGuardProtectForkTest is GuardFork {
    /// The tolerance of "lands at the target": the stock is rounded up to the next unit, so the health factor
    /// lands a hair under the exact target.
    uint256 constant TARGET_TOLERANCE = 0.0001e18;
    /// The guard predicts the health factor after from today's reads; Aave converts the repay and the withdraw
    /// to shares with its own rounding, so the two differ in the last digits (relative, 1e18 = 100%).
    uint256 constant PREDICTION_TOLERANCE = 1e12;

    address buyer = makeAddr("buyer");

    function setUp() public override {
        super.setUp();
        // The test buyer's USDC comes from Morpho Blue's balance (the flash loan has plenty left).
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(buyer, 5_000_000e6), "buyer funded");
    }

    function _deployGuard(uint256[9] memory caps) internal override returns (TutelaGuard g) {
        g = new FloorPriceSaleGuard(SPOKE, GIVER, TAKER, MORPHO, _pools(), caps, feeRecipient, deployer, buyer);
        vm.prank(buyer);
        IERC20(USDC).approve(address(g), type(uint256).max);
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
        assertGt(FloorPriceSaleGuard(address(guard)).lastStockSold(), 0, "sold");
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
        // Only the oracle falls; the pool stays at the market, so the floor (from the TWAP) sells far above the
        // oracle and each repay unit withdraws little collateral. A deep fall makes the repay to target leave dust.
        _priceFallsTo(NVDAC, 0.3e18);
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
        // Only the oracle falls; the pool stays at the market, so the floor (from the TWAP) sells far above the
        // oracle and each repay unit withdraws little collateral. A deep fall makes the repay to target leave dust.
        _priceFallsTo(NVDAC, 0.3e18);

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
}
