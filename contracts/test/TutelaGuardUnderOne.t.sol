// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {TutelaGuard} from "../src/TutelaGuard.sol";
import {GuardFork} from "./GuardFork.sol";

/// Seam 1 on the local copy of Base: a loan under 1 whose repay is set by a limit too small to bring it back. Aave
/// refuses a withdraw that leaves the health factor under 1 (FORK_FACTS.md, HealthFactorBelowThreshold), so the
/// preview and protect both refuse first with HealthStaysUnderOne(limit, health factor), and nothing moves. One test
/// per limit, then the boundary against the real spoke.
contract TutelaGuardUnderOneForkTest is GuardFork {
    /// The caller's amount: a 100 USDC call on a loan at 0.97 that the guard's own repay would rescue.
    function test_underOne_callerAmount_refuses() public {
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 0.97e18);
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.CallerAmount, false, 100e6);
    }

    /// The window's budget left: 900 of a 1,000 USDC cap used at 1.05, then the price falls to 0.97 and a call for
    /// exactly the 100 USDC left cannot bring the loan back.
    function test_underOne_windowBudget_refuses() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 1.05e18);
        vm.prank(keeper);
        guard.protect(borrower, false, 900e6);
        _priceFallsTo(NVDAC, 0.97e18);
        assertEq(guard.budgetLeft(borrower), 100e6, "100 USDC left in the window");
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.WindowBudget, false, 100e6);
    }

    /// The slice cap: 1,000 USDC on a loan at 0.97 (the guard's own repay asks for more).
    function test_underOne_sliceCap_refuses() public {
        guard = _deployGuard(_caps(1_000e6));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 0.97e18);
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.SliceCap, false, type(uint256).max);
    }

    /// The withdraw allowance: 3 NVDAc left to the guard on a loan at 0.97.
    function test_underOne_allowance_refuses() public {
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 3e8);
        _priceFallsTo(NVDAC, 0.97e18);
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.Allowance, false, type(uint256).max);
    }

    /// The guarded stock supplied: 3 NVDAc guarded beside 1,000 AAPLc; the AAPLc price falls to put the loan at 0.97,
    /// and selling every guarded NVDAc cannot bring it back.
    function test_underOne_guardedStock_refuses() public {
        _supply(NVDAC, 3e8);
        _supply(AAPLC, 1_000e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(AAPLC, 0.97e18);
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.GuardedStock, false, type(uint256).max);
    }

    /// The boundary, on a loan at 0.996 with no tip, against the real spoke. The guard's smallest accepted caller
    /// amount goes through Aave (its health factor right after the withdraw is at least 1) and the protect passes;
    /// one unit less, the preview refuses. Aave's own health factor there is under the guard's plain model (the
    /// rounding the margin covers) and above 1 by at most 1e-9.
    function test_underOne_boundary_matchesTheSpoke() public {
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 0.996e18);
        uint256 lo = 5e6;
        uint256 hi = 5_000e6;
        assertFalse(_previewPasses(lo), "5 USDC leaves the loan under 1");
        assertTrue(_previewPasses(hi), "5,000 USDC brings it back");
        while (hi - lo > 1) {
            uint256 mid = (lo + hi) / 2;
            if (_previewPasses(mid)) hi = mid;
            else lo = mid;
        }
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, true, hi);
        (bool withdrawn, uint256 aaveHealthFactor) = _aaveRepayThenWithdraw(NVDAC, plan.repay, plan.slice);
        assertTrue(withdrawn, "Aave lets the withdraw through at the guard's boundary");
        assertGe(aaveHealthFactor, 1e18, "at least 1 right after the withdraw");
        assertLe(aaveHealthFactor, 1e18 + 1e9, "and only just");
        assertLe(aaveHealthFactor, plan.healthFactorAfter, "the plain model reads at or above Aave");

        try guard.previewProtect(borrower, true, lo) {
            assertTrue(false, "one unit less, the preview refuses");
        } catch (bytes memory err) {
            _assertUnderOne(err, TutelaGuard.RepayLimit.CallerAmount);
        }
        vm.prank(keeper);
        guard.protect(borrower, true, hi);
        assertGe(LOAN.getUserAccountData(borrower).healthFactor, 1e18, "the protect at the boundary went through");
    }

    function _previewPasses(uint256 maxRepay) internal view returns (bool) {
        try guard.previewProtect(borrower, true, maxRepay) {
            return true;
        } catch {
            return false;
        }
    }
}
