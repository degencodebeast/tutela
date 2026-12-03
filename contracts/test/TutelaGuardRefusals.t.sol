// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../src/TutelaGuard.sol";
import {WithdrawPermit} from "../src/AavePermits.sol";
import {ISpokeLoan} from "../src/AaveV4Money.sol";
import {CollateralChecks} from "../src/CollateralChecks.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {IAaveSpoke, IAccessManagerCanCall, IGiverPositionManager, ITakerPositionManager} from "./fork/AaveV4.sol";
import {GuardFork} from "./GuardFork.sol";

interface ISpokeWithdrawAll {
    function withdraw(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
}

interface ISpokeReserveConfigSet {
    function updateReserveConfig(uint256 reserveId, IAaveSpoke.ReserveConfig calldata config) external;
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Where protect refuses, always for a stranger caller: above the trigger, after revoke, with no rule, a tiny
/// call; after the borrower removes an approval or turns the guard off from the wallet with no Tutela site; when
/// the guarded stock or the allowance left is under one minimum slice. Then the highest trigger at work, and the
/// collateral flag after a stranger's supply on the borrower's behalf.
contract TutelaGuardRefusalsForkTest is GuardFork {
    uint256 constant TSLAC = 6;
    address stranger = makeAddr("stranger");

    // ---------------------------------------------------------------- R25, R2: a stranger is refused

    function test_stranger_aboveTheTrigger_isRefused() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.16e18);
        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.HealthAboveTrigger.selector, hf, 1.15e18), 1_000e6);
    }

    function test_stranger_afterRevoke_isRefused() public {
        _guardedLoanUnderTrigger();
        WithdrawPermit memory p = _permit(NVDAC, 0);
        vm.prank(borrower);
        guard.revoke(p, _sign(_permitDigest(p)));
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.RuleOff.selector), 1_000e6);
    }

    function test_stranger_noRuleEverSet_isRefused() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _priceFallsTo(NVDAC, 1.1e18);
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.RuleOff.selector), 1_000e6);
    }

    /// A stranger's tiny call: 1 USDC on a loan whose live debt and repay to target are far above the minimum.
    function test_stranger_tinyCall_isRefused() public {
        _guardedLoanUnderTrigger();
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, 1e6, 5e6), 1e6);
    }

    /// A health factor exactly at the trigger is not under it: refused.
    function test_healthFactorExactlyAtTheTrigger_isRefused() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.2e18);
        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(borrower);
        guard.setRule(hf, hf + 0.1e18);
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.HealthAboveTrigger.selector, hf, hf), type(uint256).max);
    }

    /// The check after the call reads Aave's own health factor: if Aave reports no rise (here its read is held at
    /// the value before), protect reverts even though the guard's plan predicted a rise.
    function test_aaveReportsNoRiseAfterTheCall_protectReverts() public {
        _guardedLoanUnderTrigger();
        bytes memory read = abi.encodeCall(ISpokeLoan.getUserAccountData, (borrower));
        (, bytes memory before) = SPOKE.staticcall(read);
        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        vm.mockCall(SPOKE, read, before);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).healthFactorAfter, hf, "the plan rises");
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.HealthNotRaised.selector, hf, hf));
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
    }

    // ---------------------------------------------------------------- Q30: approvals removed

    /// The borrower removes the Giver with the spoke's own call: the plan still reads fine (it checks no
    /// approval), but protect reverts at the Giver repay and nothing moves.
    function test_giverApprovalRemoved_protectReverts_previewStillPlans() public {
        _guardedLoanUnderTrigger();
        vm.prank(borrower);
        IAaveSpoke(SPOKE).setUserPositionManager(GIVER, false);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).repay, 0, "the preview cannot see it");
        _protectRevertsWithNothingMoved(abi.encodeWithSignature("Unauthorized()"));
    }

    function test_takerApprovalRemoved_protectReverts_previewStillPlans() public {
        _guardedLoanUnderTrigger();
        vm.prank(borrower);
        IAaveSpoke(SPOKE).setUserPositionManager(TAKER, false);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).repay, 0, "the preview cannot see it");
        _protectRevertsWithNothingMoved(abi.encodeWithSignature("Unauthorized()"));
    }

    // ---------------------------------------------------------------- Q30: under one minimum slice

    /// The guarded stock supplied is worth less than one minimum slice (the stock for a 5 USDC repay with its
    /// fee and tip): the repay the stock allows is under the minimum, so protect and the preview refuse.
    function test_guardedStockUnderOneMinimumSlice_isRefused() public {
        _supply(AAPLC, 100e8);
        _supply(NVDAC, 0.02e8); // about 3 USDC of NVDAc
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.1e18);
        _refusedUnderTheMinimum();
    }

    /// The allowance left is under one minimum slice, with plenty of stock supplied.
    function test_allowanceLeftUnderOneMinimumSlice_isRefused() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 0.02e8);
        _priceFallsTo(NVDAC, 1.1e18);
        _refusedUnderTheMinimum();
    }

    // ---------------------------------------------------------------- Q42: guard off with no Tutela site

    /// From the wallet alone (for example Basescan's write tab): the Taker's own approveWithdraw(spoke, reserveId,
    /// guard, 0), sent by the borrower, sets the allowance left to 0. Protect then refuses: the allowance allows no
    /// repay. The rule itself stays on in the guard.
    function test_guardOffWithNoSite_takerApproveWithdrawZero_protectIsRefused() public {
        _guardedLoanUnderTrigger();
        vm.prank(borrower);
        ITakerPositionManager(TAKER).approveWithdraw(SPOKE, NVDAC, address(guard), 0);
        assertEq(_allowanceLeft(NVDAC), 0, "allowance left 0");
        assertTrue(guard.ruleOf(borrower).active, "the rule stays on");
        _strangerRefused(abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, 0, 5e6), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, 0, 5e6));
        vm.prank(keeper);
        guard.protect(borrower, true, type(uint256).max);
    }

    // ---------------------------------------------------------------- R27: the highest trigger at work

    /// The highest trigger with the closest target and with the highest target: protect from just under 1.35
    /// lifts the loan to each target.
    function test_highestTrigger_withTheClosestAndTheHighestTarget_protectReachesTheTarget() public {
        assertLt(guard.MAX_TRIGGER(), 1.4e18, "under the page's 1.4 safe limit");
        assertLe(guard.MAX_TRIGGER() + guard.MIN_TARGET_ABOVE_TRIGGER(), guard.MAX_TARGET(), "a target fits");
        _highestTriggerReaches(1.4e18);
    }

    function test_highestTrigger_withTheHighestTarget_protectReachesTheTarget() public {
        _highestTriggerReaches(1.6e18);
    }

    // ---------------------------------------------------------------- Q39: collateral flag and a pause

    /// The borrower empties a non-guarded stock and turns its collateral flag off with Aave's own call; a
    /// stranger then supplies 1 unit on the borrower's behalf through the Giver. The flag stays off, so a pause of
    /// that stock does not stop protect.
    function test_flagTurnedOff_strangerSuppliesOneUnitOnBehalf_flagStaysOff_pauseDoesNotStopProtect() public {
        _supply(TSLAC, 1e8);
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        vm.startPrank(borrower);
        ISpokeWithdrawAll(SPOKE).withdraw(TSLAC, type(uint256).max, borrower);
        IAaveSpoke(SPOKE).setUsingAsCollateral(TSLAC, false, borrower);
        vm.stopPrank();
        (bool flag,) = LOAN.getUserReserveStatus(TSLAC, borrower);
        assertFalse(flag, "flag off");

        _strangerSuppliesOneUnit(TSLAC);
        (flag,) = LOAN.getUserReserveStatus(TSLAC, borrower);
        assertFalse(flag, "flag stays off after the stranger's supply");
        assertEq(LOAN.getUserSuppliedAssets(TSLAC, borrower), 1, "the unit is supplied");

        _pauseReserve(TSLAC);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "protect runs");
    }

    /// Without turning the flag off (Aave keeps it on after a full withdraw), the stranger's 1 unit makes the
    /// paused stock part of the loan again, and protect refuses: the known limit of Q39.
    function test_flagLeftOn_strangerSuppliesOneUnitOnBehalf_pauseStopsProtect() public {
        _supply(TSLAC, 1e8);
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        vm.prank(borrower);
        ISpokeWithdrawAll(SPOKE).withdraw(TSLAC, type(uint256).max, borrower);

        _strangerSuppliesOneUnit(TSLAC);
        (bool flag,) = LOAN.getUserReserveStatus(TSLAC, borrower);
        assertTrue(flag, "flag on");
        _pauseReserve(TSLAC);
        _priceFallsTo(NVDAC, 1.1e18);
        _strangerRefused(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, TSLAC), type(uint256).max);
    }

    // ---------------------------------------------------------------- helpers

    /// NVDAc loan of 100 NVDAc at 1.5, guard on (trigger 1.15, target 1.25), NVDAc falls to health factor 1.1.
    function _guardedLoanUnderTrigger() internal {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
    }

    function _strangerRefused(bytes memory reason, uint256 maxRepay) internal {
        vm.expectRevert(reason);
        guard.previewProtect(borrower, false, maxRepay);
        vm.expectRevert(reason);
        vm.prank(stranger);
        guard.protect(borrower, false, maxRepay);
    }

    function _protectRevertsWithNothingMoved(bytes memory reason) internal {
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        vm.expectRevert(reason);
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "stock unchanged");
    }

    /// The preview's refusal is RepayBelowMinimum with a repay under 5 USDC, and protect refuses the same way.
    function _refusedUnderTheMinimum() internal {
        bytes memory reason;
        try guard.previewProtect(borrower, false, type(uint256).max) {
            revert("the preview should refuse");
        } catch (bytes memory r) {
            reason = r;
        }
        assertEq(bytes4(reason), TutelaGuard.RepayBelowMinimum.selector, "RepayBelowMinimum");
        (uint256 repay, uint256 minimumRepay) = abi.decode(_args(reason), (uint256, uint256));
        assertLt(repay, 5e6, "the repay allowed is under the minimum");
        assertEq(minimumRepay, 5e6, "the minimum");
        vm.expectRevert(reason);
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
    }

    function _highestTriggerReaches(uint256 target) internal {
        _openLoan(NVDAC, 100e8, 1.8e18);
        _setup(NVDAC, 100e8);
        uint256 highestTrigger = guard.MAX_TRIGGER();
        vm.prank(borrower);
        guard.setRule(highestTrigger, target);
        _priceFallsTo(NVDAC, 1.34e18);
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
        uint256 hf = LOAN.getUserAccountData(borrower).healthFactor;
        assertGe(hf, target, "at or above the target");
        assertLt(hf, target + 0.01e18, "and close to it");
    }

    function _strangerSuppliesOneUnit(uint256 reserveId) internal {
        StandInStockToken token = _standIn(reserveId);
        token.mint(stranger, 1);
        vm.startPrank(stranger);
        token.approve(GIVER, 1);
        IGiverPositionManager(GIVER).supplyOnBehalfOf(SPOKE, reserveId, 1, borrower);
        vm.stopPrank();
    }

    /// Pauses the reserve as the spoke's pause admin would (the access manager allows the call).
    function _pauseReserve(uint256 reserveId) internal {
        vm.mockCall(
            IAaveSpoke(SPOKE).authority(),
            abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector),
            abi.encode(true, 0)
        );
        IAaveSpoke.ReserveConfig memory config = IAaveSpoke(SPOKE).getReserveConfig(reserveId);
        config.paused = true;
        ISpokeReserveConfigSet(SPOKE).updateReserveConfig(reserveId, config);
    }

    function _args(bytes memory reason) internal pure returns (bytes memory args) {
        args = new bytes(reason.length - 4);
        for (uint256 i; i < args.length; i++) {
            args[i] = reason[i + 4];
        }
    }
}
