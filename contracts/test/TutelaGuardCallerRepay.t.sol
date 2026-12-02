// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {FloorFork} from "./FloorFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The caller's repay amount: protect repays min(caller amount, the guard's own computed repay). The cap, floor and
/// band stay the guard's. Through the worst steady fall the cap-sized slice cannot fill inside the floor, and a
/// smaller caller amount sells.
contract TutelaGuardCallerRepayForkTest is FloorFork {
    uint256 constant AMZNC = 1;
    /// Deploy slice caps (FORK_FACTS.md, baseBand and slice cap per stock).
    uint256 constant NVDAC_CAP = 217_916e6;
    uint256 constant AMZNC_CAP = 215_385e6;
    /// Slices that fit after the fall: 20,000 USDC on NVDAc; AMZNc's live fee is higher there and 20,000 still
    /// oversells, so it takes 10,000.
    uint256 constant NVDAC_SLICE = 20_000e6;
    uint256 constant AMZNC_SLICE = 10_000e6;

    // ---------------------------------------------------------------- F1: the slice shrinks to fit (R58)

    function test_worstSteadyFall_nvdac_capAmountOversells_smallerAmountSellsAboveTheFloor() public {
        _bigLoanAfterTheWorstSteadyFall(NVDAC, NVDAC_CAP);
        _capOversells_smallerSells(NVDAC_CAP, NVDAC_SLICE);
    }

    function test_worstSteadyFall_amznc_capAmountOversells_smallerAmountSellsAboveTheFloor() public {
        _bigLoanAfterTheWorstSteadyFall(AMZNC, AMZNC_CAP);
        _capOversells_smallerSells(AMZNC_CAP, AMZNC_SLICE);
    }

    // ---------------------------------------------------------------- min(caller amount, computed repay)

    /// The caller asks for less than the guard computes: the repay is the caller's amount.
    function test_callerAmountUnderTheComputedRepay_repaysTheCallerAmount() public {
        _guardedNvdacBesideFallingAaplc(TEST_SLICE_CAP);
        uint256 computed = _repayOfProtect(type(uint256).max);
        assertGt(computed, 1_234e6, "the computed repay is larger");
        assertEq(_repayOfProtect(1_234e6), 1_234e6, "repay = the caller amount");
    }

    /// The caller asks for more than the guard computes: the repay is the guard's own.
    function test_callerAmountOverTheComputedRepay_repaysTheComputedRepay() public {
        _guardedNvdacBesideFallingAaplc(TEST_SLICE_CAP);
        uint256 computed = _repayOfProtect(type(uint256).max);
        assertLt(computed, 4_321_000e6, "the computed repay is smaller");
        assertEq(_repayOfProtect(4_321_000e6), computed, "repay = the computed repay");
    }

    /// The cap stays the guard's: a caller amount over the cap repays the cap.
    function test_callerAmountOverTheCap_repaysTheCap() public {
        _guardedNvdacBesideFallingAaplc(3_456e6);
        assertEq(_repayOfProtect(7_890e6), 3_456e6, "repay = the cap");
    }

    /// previewProtect takes the same amount and runs the same plan as protect (Q62a), so the preview's repay is the
    /// repay that protect makes, at either side of the min.
    function test_previewWithTheCallerAmount_matchesWhatProtectRepays() public {
        _guardedNvdacBesideFallingAaplc(TEST_SLICE_CAP);
        assertEq(guard.previewProtect(borrower, false, 2_468e6).repay, _repayOfProtect(2_468e6), "under the computed");
        assertEq(
            guard.previewProtect(borrower, false, 9_876_000e6).repay, _repayOfProtect(9_876_000e6), "over the computed"
        );
        assertEq(guard.previewProtect(borrower, false, 2_468e6).repay, 2_468e6, "the caller amount");
    }

    /// A zero amount, or one under the minimum repay, refuses with the existing RepayBelowMinimum (Q62a), both in
    /// protect and in its preview.
    function test_zeroOrUnderTheMinimumAmount_refusesWithRepayBelowMinimum() public {
        _guardedNvdacBesideFallingAaplc(TEST_SLICE_CAP);
        uint256 minimum = guard.MIN_REPAY();
        uint256[2] memory amounts = [uint256(0), minimum - 1];
        for (uint256 i; i < amounts.length; i++) {
            bytes memory refusal = abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, amounts[i], minimum);
            vm.expectRevert(refusal);
            guard.previewProtect(borrower, false, amounts[i]);
            vm.expectRevert(refusal);
            vm.prank(keeper);
            guard.protect(borrower, false, amounts[i]);
        }
    }

    // ---------------------------------------------------------------- helpers

    /// At the cap the pool asks for more stock than the floor allows; with the smaller caller amount the sale fills at
    /// or above the floor, and the loan improves.
    function _capOversells_smallerSells(uint256 cap, uint256 slice) internal {
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, cap);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "nothing changed");

        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, slice);
        uint256[12] memory f = _receiptData();
        assertEq(f[0], slice, "repaid the caller amount");
        // USDC per whole stock, 18 decimals, rounded down: usdcReceived (6) x 1e8 x 1e18 / (stockSold (8) x 1e6).
        assertGe(f[4] * 1e8 * 1e18 / (f[2] * 1e6), f[7], "sold at or above the floor");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "health factor rose");
    }

    /// The gate's loan: about $1.6M of `stock` at health factor 1.4, rule 1.35 / 1.6, the deploy cap, then the worst
    /// steady fall.
    function _bigLoanAfterTheWorstSteadyFall(uint256 stock, uint256 cap) internal {
        uint256[9] memory caps;
        caps[stock] = cap;
        guard = _deployGuard(caps);
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
        _openLoan(stock, 1_600_000e8 * 1e8 / price, 1.4e18);
        _setup(stock, type(uint256).max);
        vm.prank(borrower);
        guard.setRule(1.35e18, 1.6e18);
        _poolAtTheOracle(stock);
        _steadyFall(stock);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.35e18, "under the trigger after the fall");
    }

    function _repayOfProtect(uint256 maxRepay) internal returns (uint256 repay) {
        uint256 snapshot = vm.snapshotState();
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, maxRepay);
        repay = _receiptData()[0];
        vm.revertToState(snapshot);
    }

    function _receiptData() internal returns (uint256[12] memory f) {
        uint256 found;
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            f = abi.decode(logs[i].data, (uint256[12]));
        }
        assertEq(found, 1, "one receipt");
    }
}
