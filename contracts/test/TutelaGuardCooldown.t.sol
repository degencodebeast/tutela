// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../src/TutelaGuard.sol";
import {WithdrawPermit} from "../src/AavePermits.sol";
import {GuardFork} from "./GuardFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json, with the real
/// guard and its real NVDAc pool (stock stand-in). The full cooldown: a protect after which Aave's health factor is at
/// or above the rule's target stops every protect for that borrower for 15 minutes. The volume budget applies to
/// that protect too, refuses rather than shrinks, and is kept per borrower through revoke and setup again (R2).
contract TutelaGuardCooldownForkTest is GuardFork {
    address stranger = makeAddr("stranger");

    /// A repay that reaches the target starts the 15-minute cooldown: under the trigger again, every caller is
    /// refused until it ends, and protect runs again from its last second on.
    function test_repayReachingTheTarget_startsTheFullCooldown() public {
        _guardedLoanUnderTrigger();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGe(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, "at the target");
        uint256 endsAt = block.timestamp + guard.FULL_COOLDOWN();
        assertEq(guard.budgetOf(borrower).cooldownEnds, endsAt, "15 minutes from now");

        _priceFallsTo(NVDAC, 1.1e18);
        _refused(abi.encodeWithSelector(TutelaGuard.InCooldown.selector, endsAt));
        vm.warp(endsAt - 1);
        _priceFallsTo(NVDAC, 1.1e18);
        _refused(abi.encodeWithSelector(TutelaGuard.InCooldown.selector, endsAt));

        vm.warp(endsAt);
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "runs again when the cooldown ends");
    }

    /// A health factor after the call exactly at the target starts the cooldown: the target counts as reached. A
    /// capped slice is measured once with a far target, then the target is set to the health factor it gave. The
    /// guard sizes at the floor, so its repay to that target is above the cap and the same capped slice runs again.
    function test_healthFactorAfterExactlyAtTheTarget_startsTheFullCooldown() public {
        uint256 cap = 2_000e6;
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, cap);
        vm.prank(borrower);
        guard.setRule(1.15e18, 1.6e18);

        uint256 snap = vm.snapshotState();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        uint256 reached = LOAN.getUserAccountData(borrower).healthFactor;
        vm.revertToState(snap);
        assertGe(reached, 1.2e18, "a target the rule allows");

        vm.prank(borrower);
        guard.setRule(1.15e18, reached);
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).repay, cap, "the cap still binds");
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserAccountData(borrower).healthFactor, reached, "exactly at the target");
        assertEq(guard.budgetOf(borrower).cooldownEnds, block.timestamp + guard.FULL_COOLDOWN(), "cooldown starts");
    }

    /// A repay that leaves the loan under the target starts no cooldown: only the window's budget waits.
    function test_repayUnderTheTarget_startsNoCooldown() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 1.05e18);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, "under the target");
        assertEq(guard.budgetOf(borrower).cooldownEnds, 0, "no cooldown");

        vm.warp(block.timestamp + guard.BUDGET_WINDOW());
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// The budget applies to the protect that would reach the target too: after a stranger's 5 USDC, a cap just
    /// under 5 USDC + the repay to target refuses that repay.
    function test_budget_appliesToTheRepayThatReachesTheTarget() public {
        uint256 toTarget = _strangerRepaysFiveThenCapJustUnderTheRest();
        bytes memory refusal =
            abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 5e6, toTarget, toTarget + 4e6);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.expectRevert(refusal);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// The guard refuses; it never shrinks the repay to the budget left. Nothing moves, and the caller who asks for
    /// the budget left is served.
    function test_budget_refusesAndNeverShrinks_theCallerAsksForTheBudgetLeft() public {
        uint256 toTarget = _strangerRepaysFiveThenCapJustUnderTheRest();
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 5e6, toTarget, toTarget + 4e6));
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "nothing repaid");

        uint256 left = guard.budgetLeft(borrower);
        assertEq(left, toTarget - 1e6, "the cap less the stranger's 5 USDC");
        vm.prank(keeper);
        guard.protect(borrower, false, left);
        assertEq(guard.budgetOf(borrower).repaidInWindow, toTarget + 4e6, "the window is full");
        assertEq(guard.budgetLeft(borrower), 0, "nothing left");
    }

    /// The budget and the cooldown are the borrower's, not the rule's: revoke and setup again keep both.
    function test_budgetAndCooldown_surviveRevokeAndSetupAgain() public {
        _guardedLoanUnderTrigger();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        TutelaGuard.Budget memory before = guard.budgetOf(borrower);
        assertGt(before.cooldownEnds, block.timestamp, "in cooldown");
        assertGt(before.repaidInWindow, 0, "a repay in the window");

        WithdrawPermit memory p = _permit(NVDAC, 0);
        vm.prank(borrower);
        guard.revoke(p, _sign(_permitDigest(p)));
        _setup(NVDAC, 100e8);

        TutelaGuard.Budget memory afterSetup = guard.budgetOf(borrower);
        assertEq(afterSetup.windowStart, before.windowStart, "window kept");
        assertEq(afterSetup.repaidInWindow, before.repaidInWindow, "repaid kept");
        assertEq(afterSetup.cooldownEnds, before.cooldownEnds, "cooldown kept");
        _priceFallsTo(NVDAC, 1.1e18);
        _refused(abi.encodeWithSelector(TutelaGuard.InCooldown.selector, before.cooldownEnds));
    }

    /// In the full cooldown no protect runs, so the budget left is 0, also after the window has ended; a caller who
    /// asks for it is refused for the cooldown, never for the budget. From the cooldown's last second on, the window
    /// is long over and the whole cap is left, and protect takes it.
    function test_budgetLeft_isZeroInTheFullCooldown_andTheWholeCapWhenItEnds() public {
        _guardedLoanUnderTrigger();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        uint256 endsAt = guard.budgetOf(borrower).cooldownEnds;
        assertEq(guard.budgetLeft(borrower), 0, "0 in the window of the protect");

        vm.warp(block.timestamp + guard.BUDGET_WINDOW());
        _priceFallsTo(NVDAC, 1.1e18);
        uint256 left = guard.budgetLeft(borrower);
        assertEq(left, 0, "0 after the window, still in the cooldown");
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.InCooldown.selector, endsAt));
        vm.prank(keeper);
        guard.protect(borrower, false, left);

        vm.warp(endsAt - 1);
        assertEq(guard.budgetLeft(borrower), 0, "0 at the cooldown's last second");
        vm.warp(endsAt);
        _priceFallsTo(NVDAC, 1.1e18);
        left = guard.budgetLeft(borrower);
        assertEq(left, TEST_SLICE_CAP, "the whole cap when the cooldown ends");
        vm.prank(keeper);
        guard.protect(borrower, false, left);
    }

    /// The budget left of a borrower with no protect yet is the guarded stock's whole cap; with no rule, 0.
    function test_budgetLeft_isTheWholeCapBeforeAnyProtect_andZeroWithNoRule() public {
        assertEq(guard.budgetLeft(borrower), 0, "no rule");
        _guardedLoanUnderTrigger();
        assertEq(guard.budgetLeft(borrower), TEST_SLICE_CAP, "the whole cap");
    }

    // ---------------------------------------------------------------- helpers

    function _guardedLoanUnderTrigger() internal {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
    }

    /// A stranger repays 5 USDC; then the owner lowers the cap to the keeper's repay to target + 4 USDC, so that repay
    /// with the stranger's 5 passes the cap by 1 USDC. Returns the keeper's repay to target.
    function _strangerRepaysFiveThenCapJustUnderTheRest() internal returns (uint256 toTarget) {
        _guardedLoanUnderTrigger();
        vm.prank(stranger);
        guard.protect(borrower, false, 5e6);
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertApproxEqAbs(plan.healthFactorAfter, 1.25e18, 0.0001e18, "this repay is the repay to target");
        toTarget = plan.repay;
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, toTarget + 4e6);
    }

    function _refused(bytes memory reason) internal {
        vm.expectRevert(reason);
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.expectRevert(reason);
        vm.prank(stranger);
        guard.protect(borrower, false, type(uint256).max);
    }
}
