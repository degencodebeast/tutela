// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {FloorPriceSaleGuard} from "./FloorPriceSaleGuard.sol";
import {GuardFork} from "./GuardFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The policy around protect: the volume budget per short window, the owner's lower-only slice cap and the
/// minimum tip inside its hard bounds. The sale is the stand-in at the floor (FloorPriceSaleGuard), so each
/// repay is exactly what the guard sized.
contract TutelaGuardPolicyForkTest is GuardFork {
    /// The slice cap of these tests, in USDC: small next to the loan, so each protect leaves it under the trigger.
    uint256 constant CAP = 1_000e6;

    address buyer = makeAddr("buyer");
    address stranger = makeAddr("stranger");

    function setUp() public override {
        super.setUp();
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(buyer, 5_000_000e6), "buyer funded");
        guard = _deployGuard(_caps(CAP));
    }

    function _deployGuard(uint256[9] memory caps) internal override returns (TutelaGuard g) {
        g = new FloorPriceSaleGuard(SPOKE, GIVER, TAKER, MORPHO, _pools(), caps, feeRecipient, deployer, buyer);
        vm.prank(buyer);
        IERC20(USDC).approve(address(g), type(uint256).max);
    }

    // ---------------------------------------------------------------- volume budget (R2)

    /// Two calls in one window that together pass the cap: the second is refused with the budget's own error, and
    /// the preview says the same.
    function test_budget_twoCallsInOneWindowOverTheCap_secondIsRefused() public {
        _bigLoanUnderTrigger();
        _protectAs(keeper, 600e6);
        vm.warp(block.timestamp + guard.BUDGET_WINDOW() - 1);

        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 600e6, 450e6, CAP);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, 450e6);
        vm.expectRevert(refusal);
        vm.prank(keeper);
        guard.protect(borrower, false, 450e6);
    }

    /// Inside one window the calls add up to the cap and no further.
    function test_budget_callsUpToTheCapInOneWindow_areAllowed() public {
        _bigLoanUnderTrigger();
        _protectAs(keeper, 600e6);
        _protectAs(keeper, 400e6);
        assertEq(guard.budgetOf(borrower).repaidInWindow, CAP, "the window holds exactly the cap");
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, CAP, 5e6, CAP));
        vm.prank(keeper);
        guard.protect(borrower, false, 5e6);
    }

    /// When the window ends, a new one starts with the whole cap.
    function test_budget_afterTheWindowEnds_aNewWindowStartsWithTheWholeCap() public {
        _bigLoanUnderTrigger();
        uint256 firstStart = block.timestamp;
        _protectAs(keeper, CAP);
        vm.warp(firstStart + guard.BUDGET_WINDOW());

        uint256 repaid = _protectAs(keeper, type(uint256).max);
        assertEq(repaid, CAP, "a whole slice again");
        TutelaGuard.Budget memory budget = guard.budgetOf(borrower);
        assertEq(budget.windowStart, firstStart + guard.BUDGET_WINDOW(), "the new window starts at this call");
        assertEq(budget.repaidInWindow, CAP, "only the new call counts");
    }

    /// budgetLeft follows the window: the rest of the cap inside it, the whole cap once it ends, and protect then
    /// allows that whole cap.
    function test_budgetLeft_inAFreshWindow_isTheWholeCap() public {
        _bigLoanUnderTrigger();
        _protectAs(keeper, 600e6);
        assertEq(guard.budgetLeft(borrower), CAP - 600e6, "the rest of this window");
        vm.warp(block.timestamp + guard.BUDGET_WINDOW());
        assertEq(guard.budgetLeft(borrower), CAP, "a fresh window has the whole cap");
        assertEq(_protectAs(keeper, CAP), CAP, "and protect allows the whole cap");
    }

    /// A stranger's small repay uses only its own share; the keeper still has the rest of the window.
    function test_budget_strangersSmallRepay_leavesTheRestToTheKeeper() public {
        _bigLoanUnderTrigger();
        _protectAs(stranger, 5e6);

        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 5e6, CAP, CAP));
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        assertEq(_protectAs(keeper, CAP - 5e6), CAP - 5e6, "the keeper repays the rest of the budget");
        assertEq(guard.budgetOf(borrower).repaidInWindow, CAP, "stranger and keeper share one budget");
    }

    /// The window counts the repay the guard made, never the caller's amount.
    function test_budget_countsTheActualRepay_notTheCallersAmount() public {
        _bigLoanUnderTrigger();
        uint256 repaid = _protectAs(keeper, 7_000e6);
        assertEq(repaid, CAP, "the guard repays its own size, the cap");
        assertEq(guard.budgetOf(borrower).repaidInWindow, CAP, "the window adds the cap, not 7,000");
    }

    // ---------------------------------------------------------------- owner: slice cap (R29)

    function test_lowerSliceCap_theNextProtectRepaysAtMostTheNewCap() public {
        _bigLoanUnderTrigger();
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, 300e6);
        assertEq(guard.sliceCap(NVDAC), 300e6, "lowered");
        assertEq(guard.sliceCap(AAPLC), CAP, "other stocks unchanged");
        assertEq(_protectAs(keeper, type(uint256).max), 300e6, "repays the new cap");
    }

    function test_lowerSliceCap_toZero_turnsTheStockOff() public {
        _bigLoanUnderTrigger();
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, 0);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.StockOff.selector, NVDAC));
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    function test_lowerSliceCap_aRaise_reverts_theSameValueChangesNothing() public {
        vm.startPrank(deployer);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.SliceCapNotLowered.selector, NVDAC, CAP, CAP + 1));
        guard.lowerSliceCap(NVDAC, CAP + 1);
        guard.lowerSliceCap(NVDAC, CAP);
        vm.stopPrank();
        assertEq(guard.sliceCap(NVDAC), CAP, "unchanged");
    }

    function test_lowerSliceCap_onTheUsdcReserveOrPastTheLastStock_reverts() public {
        vm.startPrank(deployer);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.NotAStock.selector, USDC_RESERVE));
        guard.lowerSliceCap(USDC_RESERVE, 0);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.NotAStock.selector, 9));
        guard.lowerSliceCap(9, 0);
        vm.stopPrank();
    }

    function test_lowerSliceCap_byAnyoneButTheOwner_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        vm.prank(stranger);
        guard.lowerSliceCap(NVDAC, 0);
        assertEq(guard.sliceCap(NVDAC), CAP, "unchanged");
    }

    // ---------------------------------------------------------------- owner: minimum tip (R28)

    function test_minTip_startsAtTenCents_insideItsHardBounds() public view {
        assertEq(guard.minTip(), 0.1e6, "0.10 USDC");
        assertEq(guard.MIN_TIP_LOW(), 0.05e6, "lowest 0.05 USDC");
        assertEq(guard.MIN_TIP_HIGH(), 1e6, "highest 1.00 USDC");
    }

    function test_setMinTip_atBothBounds_isAccepted() public {
        vm.startPrank(deployer);
        guard.setMinTip(0.05e6);
        assertEq(guard.minTip(), 0.05e6, "lowest");
        guard.setMinTip(1e6);
        assertEq(guard.minTip(), 1e6, "highest");
        vm.stopPrank();
    }

    function test_setMinTip_outsideTheBounds_reverts() public {
        vm.startPrank(deployer);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.MinTipOutOfBounds.selector, 0.05e6 - 1));
        guard.setMinTip(0.05e6 - 1);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.MinTipOutOfBounds.selector, 1e6 + 1));
        guard.setMinTip(1e6 + 1);
        vm.stopPrank();
        assertEq(guard.minTip(), 0.1e6, "unchanged");
    }

    function test_setMinTip_byAnyoneButTheOwner_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, stranger));
        vm.prank(stranger);
        guard.setMinTip(0.5e6);
    }

    /// An uncut 50 USDC repay (the slice cap lowered to 50): 0.1% is 0.05, so the minimum tip decides the tip, here
    /// the owner's new 0.70.
    function test_setMinTip_isPaidByTheNextProtect() public {
        _bigLoanUnderTrigger();
        vm.startPrank(deployer);
        guard.setMinTip(0.7e6);
        guard.lowerSliceCap(NVDAC, 50e6);
        vm.stopPrank();
        uint256 before = _usdcOf(keeper);
        assertEq(_protectAs(keeper, type(uint256).max), 50e6, "the guard's own repay, the cap");
        assertEq(_usdcOf(keeper) - before, 0.7e6, "the new minimum tip");
    }

    // ---------------------------------------------------------------- owner changes are public

    function test_ownerChanges_emitTheirEvents() public {
        vm.startPrank(deployer);
        vm.expectEmit(address(guard));
        emit TutelaGuard.FeeLowered(7);
        guard.lowerFee(7);
        vm.expectEmit(address(guard));
        emit TutelaGuard.SliceCapLowered(NVDAC, 333e6);
        guard.lowerSliceCap(NVDAC, 333e6);
        vm.expectEmit(address(guard));
        emit TutelaGuard.MinTipSet(0.42e6);
        guard.setMinTip(0.42e6);
        vm.stopPrank();
    }

    // ---------------------------------------------------------------- tip on a call the caller cut

    /// A call whose amount is under the guard's own repay is cut: its tip is the plain share (0.10%), with no
    /// minimum tip. Twenty 5 USDC calls by a stranger in one window tip 20 x 0.005 = 0.100000 USDC in total, not
    /// 20 x the 0.10 minimum. Each preview gives the tip that protect pays.
    function test_tip_twentyCutCallsOfFiveUsdc_tipTheShareOnly() public {
        _bigLoanUnderTrigger();
        uint256 before = _usdcOf(stranger);
        for (uint256 i; i < 20; i++) {
            assertEq(_tipPaidTo(stranger, 5e6), 5_000, "0.005 USDC, as the preview said");
        }
        assertEq(_usdcOf(stranger) - before, 100_000, "0.100000 USDC for 100 USDC repaid");
    }

    /// Covers: the edge of the min (own-repay side); own repay under the budget left.
    /// An uncut call on a small loan still pays the minimum tip. Here the guard's own repay is smaller than the
    /// budget left (the whole cap), so it is the bound: an amount equal to it is uncut and one unit under it is cut
    /// (the edge on the own-repay side of the min); an amount between the own repay and the budget left is uncut too.
    function test_tip_uncutSmallRepay_paysTheMinimumTip_andTheAmountEqualToTheRepayIsUncut() public {
        _openLoan(NVDAC, 2e8, 1.5e18);
        _setup(NVDAC, 2e8);
        _priceFallsTo(NVDAC, 1.13e18);
        uint256 repay = guard.previewProtect(borrower, false, type(uint256).max).repay;
        assertGt(repay, 7e6, "over the minimum repay with room for a cut");
        assertLt(repay, 100e6, "the share is under the minimum tip");

        uint256 snap = vm.snapshotState();
        assertEq(_tipPaidTo(stranger, type(uint256).max), guard.minTip(), "uncut: the minimum tip");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(stranger, repay), guard.minTip(), "the amount equal to the repay is uncut");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(stranger, repay - 1), (repay - 1) / 1_000, "one unit under: cut");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(stranger, repay + 7.77e6), guard.minTip(), "between own repay and budget left: uncut");
        vm.revertToState(snap);
        uint256 cut = repay - 1.37e6;
        assertEq(_tipPaidTo(stranger, cut), cut * 10 / 10_000, "cut: the share, no minimum");
    }

    /// Covers: the edge of the min (budget-left side); refused after the budget is used.
    /// A call is uncut when its amount reaches the smaller of the guard's own repay and the budget left. With 990 of
    /// the 1,000 cap used, the budget left is the bound: a call for the 10 left is uncut and pays the minimum tip; one
    /// unit less is cut and pays the share (the edge on the budget-left side of the min). After it the budget left is
    /// 0 and the next call in the window is refused with WindowBudgetUsed.
    function test_tip_budgetLeftCall_inAPartlyUsedWindow_isUncut_andTheNextIsRefused() public {
        _bigLoanUnderTrigger();
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).repay, CAP, "own repay: the cap");
        _protectAs(stranger, 990e6);
        assertEq(guard.budgetLeft(borrower), 10e6, "10 USDC left");

        uint256 snap = vm.snapshotState();
        assertEq(_tipPaidTo(keeper, 10e6 - 1), 9_999, "one unit under the budget left: cut, the share");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(keeper, 10e6), guard.minTip(), "the budget left: uncut, the minimum tip");
        assertEq(guard.budgetLeft(borrower), 0, "the window is full");

        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, CAP, 5e6, CAP);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, 5e6);
        vm.expectRevert(refusal);
        vm.prank(stranger);
        guard.protect(borrower, false, 5e6);
    }

    /// Covers: tiny remainder (under the minimum repay; the paid case is in TutelaGuardSale.t.sol).
    /// A tiny remainder: with 1 USDC of budget left, a call for it is refused by the minimum repay (5 USDC) before any
    /// tip, whether cut or uncut, so it pays no tip. A tip held to X% (2%) of the repay is only reachable on the
    /// full-debt path (TutelaGuardSale.t.sol, test_fullDebt_tip_*).
    function test_tip_tinyRemainderOfTheBudget_isRefusedByTheMinimumRepay() public {
        _bigLoanUnderTrigger();
        _protectAs(stranger, 5e6);
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, 6e6);
        assertEq(guard.budgetLeft(borrower), 1e6, "1 USDC left");
        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, 1e6, 5e6);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, 1e6);
        vm.expectRevert(refusal);
        vm.prank(stranger);
        guard.protect(borrower, false, 1e6);
    }

    /// Covers: order of calls.
    /// Order in one window: a keeper's cut call, then a stranger's call for the remainder. Exactly one minimum tip
    /// is paid in the window: the cut call tips its share, the remainder call the minimum.
    function test_tip_keeperCutThenRemainder_paysExactlyOneMinimumTipInTheWindow() public {
        _bigLoanUnderTrigger();
        uint256 keeperBefore = _usdcOf(keeper);
        uint256 strangerBefore = _usdcOf(stranger);
        assertEq(_tipPaidTo(keeper, 950e6), 950_000, "the keeper's cut call: the share");
        assertEq(_tipPaidTo(stranger, 50e6), guard.minTip(), "the remainder: the minimum tip");
        uint256 tips = _usdcOf(keeper) - keeperBefore + _usdcOf(stranger) - strangerBefore;
        assertEq(tips, 950_000 + guard.minTip(), "one minimum tip in the window");
        assertEq(guard.budgetLeft(borrower), 0, "the window is full");
    }

    /// The guard's own repay limited by the withdraw allowance (0.5 NVDAc, outside the dust path): an amount equal
    /// to that limited repay is uncut and pays the minimum tip; one unit under it is cut.
    function test_tip_allowanceLimitedRepay_amountEqualIsUncut_oneUnitUnderIsCut() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 0.5e8);
        _priceFallsTo(NVDAC, 1.05e18);
        uint256 repay = guard.previewProtect(borrower, false, type(uint256).max).repay;
        assertLt(repay, 100e6, "limited by the allowance, under the cap and the share's minimum");
        assertGt(LOAN.getUserTotalDebt(USDC_RESERVE, borrower) - repay, 5e6, "outside the dust path");
        uint256 snap = vm.snapshotState();
        assertEq(_tipPaidTo(stranger, repay), guard.minTip(), "equal: uncut");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(stranger, repay - 1), (repay - 1) / 1_000, "one unit under: cut");
    }

    /// Covers: order of calls; refused after the budget is used.
    /// Farming one window: twenty cut 5 USDC calls, one cut 895 USDC call, then the 5 USDC budget left, uncut. The
    /// borrower pays 1.095000 USDC of tips for 1,000 repaid: the share of 1,000 (1.000000) and less than one minimum
    /// tip more (0.095000). Then the window is full and every call is refused.
    function test_tip_farmingOneWindow_costsTheBorrowerAtMostOneMinimumTipOverTheShare() public {
        _bigLoanUnderTrigger();
        uint256 before = _usdcOf(stranger);
        for (uint256 i; i < 20; i++) {
            assertEq(_tipPaidTo(stranger, 5e6), 5_000, "cut: 0.005");
        }
        assertEq(_tipPaidTo(stranger, 895e6), 895_000, "cut: the share of 895");
        assertEq(guard.budgetLeft(borrower), 5e6, "5 left");
        assertEq(_tipPaidTo(stranger, 5e6), guard.minTip(), "the budget left: uncut, the minimum tip");
        uint256 tips = _usdcOf(stranger) - before;
        assertEq(tips, 1_095_000, "1.095000 USDC for 1,000 repaid");
        assertLe(tips - CAP * 10 / 10_000, guard.minTip(), "at most one minimum tip over the share");
        assertEq(guard.budgetLeft(borrower), 0, "the window is full");
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, CAP, 5e6, CAP));
        vm.prank(stranger);
        guard.protect(borrower, false, 5e6);
    }

    /// A cut call in one window pays the share, and a cut call in the next window still pays the share, not the
    /// minimum tip. One second before windowStart + BUDGET_WINDOW the old window is still full, so a 10 USDC call is
    /// refused. At exactly that second a new window starts: budgetLeft is the whole cap again, and a 10 USDC call is
    /// cut and tips the share, 0.010000 USDC.
    function test_tip_cutCallInTheNextWindow_stillPaysTheShare() public {
        _bigLoanUnderTrigger();
        uint256 start = block.timestamp;
        assertEq(_tipPaidTo(stranger, 990e6), 990_000, "window N: a cut call pays the share");
        assertEq(_tipPaidTo(stranger, 10e6), guard.minTip(), "the budget left: uncut");
        assertEq(guard.budgetOf(borrower).windowStart, start, "window start");

        vm.warp(start + guard.BUDGET_WINDOW() - 1);
        assertEq(guard.budgetLeft(borrower), 0, "one second before the edge: still full");
        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, CAP, 10e6, CAP);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, 10e6);
        vm.expectRevert(refusal);
        vm.prank(stranger);
        guard.protect(borrower, false, 10e6);

        vm.warp(start + guard.BUDGET_WINDOW());
        assertEq(guard.budgetLeft(borrower), CAP, "at the edge: the whole cap");
        assertEq(_tipPaidTo(stranger, 10e6), 10_000, "window N+1: a cut call still pays the share");
    }

    /// A large budget-left call tips only the share: with 500 of the 1,000 cap used, the uncut call for the 500 left
    /// tips 0.500000 USDC, the share being above the minimum tip.
    function test_tip_largeBudgetLeftCall_tipsTheShare() public {
        _bigLoanUnderTrigger();
        assertEq(_tipPaidTo(stranger, 500e6), 500_000, "cut 500: the share");
        assertEq(_tipPaidTo(stranger, 500e6), 500_000, "the 500 left, uncut: still the share");
    }

    /// The owner lowers the cap below what the window already used: the budget left is 0 and every call is refused
    /// with WindowBudgetUsed, never an arithmetic panic.
    function test_budget_capLoweredBelowTheUsedRepay_refusesWithWindowBudgetUsed() public {
        _bigLoanUnderTrigger();
        _tipPaidTo(stranger, 900e6);
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, 800e6);
        assertEq(guard.budgetLeft(borrower), 0, "nothing left");
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 900e6, 5e6, 800e6));
        vm.prank(stranger);
        guard.protect(borrower, false, 5e6);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WindowBudgetUsed.selector, 900e6, 800e6, 800e6));
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// Covers: own repay under (here equal to) the budget left.
    /// In a fresh window the budget left is the whole cap, so the rule is the guard's own repay: on the cap path
    /// (cap lowered to 50), 50 is uncut and pays the minimum tip, 50 less one unit is cut and pays the share.
    function test_tip_capPath_freshWindow_amountAtTheCapIsUncut_oneUnitUnderIsCut() public {
        _bigLoanUnderTrigger();
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, 50e6);
        assertEq(guard.budgetLeft(borrower), 50e6, "the whole cap");
        uint256 snap = vm.snapshotState();
        assertEq(_tipPaidTo(keeper, 50e6), guard.minTip(), "at the cap: uncut");
        vm.revertToState(snap);
        assertEq(_tipPaidTo(keeper, 50e6 - 1), 49_999, "one unit under: cut, the share");
    }

    /// A cut call above 25,000 USDC reaches the tip ceiling: a 26,000 USDC call (the share would be 26) tips 25.
    function test_tip_cutCallAboveTheCeilingsRepay_tipsTheCeiling() public {
        guard = _deployGuard(_caps(100_000e6));
        _openLoan(NVDAC, 2_000e8, 1.5e18);
        _setup(NVDAC, 2_000e8);
        _priceFallsTo(NVDAC, 1.05e18);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).repay, 26_000e6, "own repay over the call");
        assertEq(_tipPaidTo(stranger, 26_000e6), guard.TIP_CEILING(), "25 USDC, not the 26 USDC share");
    }

    /// The cut tip leaves out the X% bound because the share is never above it. Both are constants: this test only
    /// trips if someone edits one of the two constants so the share passes X%. It cannot guard a setter or a
    /// constructor input; neither exists.
    function test_tipShare_isNotAboveTipX() public view {
        assertLe(guard.TIP_SHARE_BPS(), guard.TIP_MAX_BPS(), "share <= X%");
    }

    // ---------------------------------------------------------------- helpers

    /// One protect by `caller` with the caller amount `maxRepay`; checks that the preview's tip is the tip paid and
    /// returns it.
    function _tipPaidTo(address caller, uint256 maxRepay) internal returns (uint256 tip) {
        uint256 previewTip = guard.previewProtect(borrower, false, maxRepay).tip;
        uint256 before = _usdcOf(caller);
        vm.prank(caller);
        guard.protect(borrower, false, maxRepay);
        tip = _usdcOf(caller) - before;
        assertEq(tip, previewTip, "the preview's tip is the tip paid");
    }

    /// A 1,000 NVDAc loan (about 150,000 USDC of stock) under its trigger: one capped slice leaves it under.
    function _bigLoanUnderTrigger() internal {
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, 1_000e8);
        _priceFallsTo(NVDAC, 1.05e18);
    }

    /// One protect by `caller` with the caller amount `maxRepay`; returns the repay the guard made.
    function _protectAs(address caller, uint256 maxRepay) internal returns (uint256 repay) {
        repay = guard.previewProtect(borrower, false, maxRepay).repay;
        vm.prank(caller);
        guard.protect(borrower, false, maxRepay);
    }
}
