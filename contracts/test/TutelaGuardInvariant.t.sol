// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ITakerPermits, WithdrawPermit} from "../src/AavePermits.sol";
import {ISpokeLoan, ISpokeOracle} from "../src/AaveV4Money.sol";
import {GuardFork} from "./GuardFork.sol";

// Runs x depth: 16 x 12 from foundry.toml's default profile and inline on each invariant. For a longer run of these
// invariants, use the deep profile (64 x 32):
//   FOUNDRY_PROFILE=deep forge test --match-path contracts/test/TutelaGuardInvariant.t.sol
// Forge applies an inline default.* value under every profile unless an inline value for that profile exists, so each
// invariant also carries its deep.* values. The deep profile sets only invariant runs and depth: it is meant for this
// file, and the fuzz suites run under it as under the default profile.

/// Test only. Drives the guard on the fork for the invariant runs: price moves, time, protects by the keeper and
/// by strangers with any caller amount, the owner's lower-only powers, and a stranger's attempts at every setting.
/// It keeps its own count of what the guard did (ghosts) for the invariants to compare.
contract GuardHandler is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    uint256 constant NVDAC = 5;

    TutelaGuard public immutable guard;
    address public immutable borrower;
    address public immutable owner;
    address[3] callers;

    /// Stock the guard withdrew, from the allowance it used.
    uint256 public withdrawn;
    uint256 public protects;
    /// The handler's own window: start and the repays it saw succeed in it.
    uint256 public windowStart;
    uint256 public repaidInWindow;
    /// Set if a window ever held more than the slice cap in force at a protect.
    bool public budgetBroken;
    /// Set if a protect ever succeeded inside a full cooldown.
    bool public cooldownBroken;
    /// Set if a stranger's settings call ever succeeded.
    bool public strangerEdited;
    /// Set if a protect reverted after its preview in the same state passed, for any cause but Oversell (the one
    /// check the preview cannot see). The guard sizes the withdraw within the allowance and refuses a plan that
    /// would leave the health factor under 1, so Aave never refuses it.
    bool public previewPassedProtectReverted;

    constructor(TutelaGuard guard_, address borrower_, address owner_) {
        guard = guard_;
        borrower = borrower_;
        owner = owner_;
        callers = [makeAddr("keeper"), makeAddr("stranger1"), borrower_];
    }

    /// The guarded stock's oracle price moves by -3% to +1%.
    function movePrice(uint256 seed) external {
        ISpokeOracle oracle = ISpokeOracle(ISpokeLoan(SPOKE).ORACLE());
        uint256 price = oracle.getReservePrice(NVDAC);
        uint256 bps = 9_700 + bound(seed, 0, 400);
        vm.mockCall(
            address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)), abi.encode(price * bps / 10_000)
        );
    }

    function passTime(uint256 seconds_) external {
        vm.warp(block.timestamp + bound(seconds_, 1, 5 minutes));
    }

    function protect(uint256 callerSeed, bool zeroTip, uint256 maxRepay) external {
        maxRepay = bound(maxRepay, 0, 4_000e6);
        address caller = callers[callerSeed % callers.length];
        uint256 cooldownEnds = guard.budgetOf(borrower).cooldownEnds;
        uint256 allowanceBefore = _allowance();
        uint256 cap = guard.sliceCap(NVDAC);
        uint256 repay;
        bool previewed;
        // The preview in the same state sizes the same repay as the protect that follows.
        try guard.previewProtect(borrower, zeroTip, maxRepay) returns (TutelaGuard.Plan memory plan) {
            repay = plan.repay;
            previewed = true;
        } catch {}
        vm.prank(caller);
        try guard.protect(borrower, zeroTip, maxRepay) {}
        catch (bytes memory err) {
            if (previewed && (err.length < 4 || bytes4(err) != TutelaGuard.Oversell.selector)) {
                previewPassedProtectReverted = true;
            }
            return;
        }
        protects++;
        if (block.timestamp < cooldownEnds) cooldownBroken = true;
        withdrawn += allowanceBefore - _allowance();
        if (block.timestamp >= windowStart + guard.BUDGET_WINDOW()) {
            windowStart = block.timestamp;
            repaidInWindow = 0;
        }
        repaidInWindow += repay;
        TutelaGuard.Budget memory budget = guard.budgetOf(borrower);
        if (repaidInWindow > cap || budget.windowStart != windowStart || budget.repaidInWindow != repaidInWindow) {
            budgetBroken = true;
        }
    }

    function ownerLowersFee(uint256 fee) external {
        vm.prank(owner);
        try guard.lowerFee(bound(fee, 0, guard.FEE_BPS())) {} catch {}
    }

    function ownerLowersCap(uint256 cap) external {
        vm.prank(owner);
        try guard.lowerSliceCap(NVDAC, bound(cap, 0, guard.sliceCap(NVDAC))) {} catch {}
    }

    function ownerSetsMinTip(uint256 tip) external {
        vm.prank(owner);
        try guard.setMinTip(bound(tip, 0, 2e6)) {} catch {}
    }

    /// A stranger tries every settings call with any values; each must revert.
    function strangerEdits(uint256 which, uint256 value) external {
        address stranger = callers[1];
        WithdrawPermit memory p = WithdrawPermit(SPOKE, NVDAC, borrower, address(guard), value, 0, block.timestamp);
        vm.startPrank(stranger);
        bool ok;
        uint256 w = which % 6;
        if (w == 0) (ok,) = address(guard).call(abi.encodeCall(guard.setRule, (1.2e18, 1.3e18)));
        if (w == 1) (ok,) = address(guard).call(abi.encodeCall(guard.lowerFee, (value % 11)));
        if (w == 2) (ok,) = address(guard).call(abi.encodeCall(guard.lowerSliceCap, (NVDAC, 0)));
        if (w == 3) (ok,) = address(guard).call(abi.encodeCall(guard.setMinTip, (0.5e6)));
        if (w == 4) (ok,) = address(guard).call(abi.encodeCall(guard.topUp, (p, "")));
        if (w == 5) (ok,) = address(guard).call(abi.encodeCall(guard.revoke, (p, "")));
        vm.stopPrank();
        if (ok) strangerEdited = true;
    }

    function _allowance() internal view returns (uint256) {
        return ITakerPermits(TAKER).withdrawAllowance(SPOKE, NVDAC, borrower, address(guard));
    }
}

/// Seam 1 invariants on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json,
/// with the real guard and its real NVDAc pool (stock stand-in). A 1,000 NVDAc loan under its trigger with a
/// 2,000 USDC slice cap; the handler moves the price and time and calls protect. Each contract below sets the
/// allowance cap its invariants need. Fixed run count: 16 runs of depth 12 (R14, R11, R2).
abstract contract GuardInvariantSetup is GuardFork {
    uint256 constant CAP = 2_000e6;

    GuardHandler handler;
    TutelaGuard.Rule ruleAtStart;

    function _allowanceCap() internal pure virtual returns (uint256);

    function setUp() public override {
        super.setUp();
        guard = _deployGuard(_caps(CAP));
        _openLoan(NVDAC, 1_000e8, 1.5e18);
        _setup(NVDAC, _allowanceCap());
        _priceFallsTo(NVDAC, 1.08e18);
        ruleAtStart = guard.ruleOf(borrower);
        handler = new GuardHandler(guard, borrower, deployer);
        targetContract(address(handler));
    }
}

/// The allowance and the preview. An 11 NVDAc allowance cap, under one full-cap protect's stock (about 13.7 NVDAc;
/// the guard's own first plan stops at about 10.8), so the guard's allowance limit binds on the first protect with
/// an amount above about 1,610 USDC.
contract TutelaGuardAllowanceInvariantForkTest is GuardInvariantSetup {
    uint256 constant ALLOWANCE_CAP = 11e8;

    function _allowanceCap() internal pure override returns (uint256) {
        return ALLOWANCE_CAP;
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_withdrawnNeverAboveTheAllowanceCap() public view {
        assertLe(handler.withdrawn(), ALLOWANCE_CAP, "withdrawn <= allowance cap");
        assertEq(_allowanceLeft(NVDAC), ALLOWANCE_CAP - handler.withdrawn(), "the allowance left is the rest");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_aProtectGoesThroughWhenItsPreviewDoes() public view {
        assertFalse(handler.previewPassedProtectReverted(), "no protect reverted after its preview passed");
    }
}

/// Tokens, the window budget and cooldown, and the settings. A 500 NVDAc allowance cap, far over the run's protects,
/// so the allowance never stops two protects in one window from passing the slice cap if the budget check fails.
contract TutelaGuardInvariantForkTest is GuardInvariantSetup {
    function _allowanceCap() internal pure override returns (uint256) {
        return 500e8;
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_guardHoldsNoTokens() public view {
        assertEq(IERC20(USDC).balanceOf(address(guard)), 0, "no USDC");
        assertEq(IERC20(LOAN.getReserve(NVDAC).underlying).balanceOf(address(guard)), 0, "no stock");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_ownerPowersOnlyLowerOrStayInBounds() public view {
        assertLe(guard.feeBps(), guard.FEE_BPS(), "fee <= 0.1%");
        assertLe(guard.sliceCap(NVDAC), CAP, "cap never raised");
        assertGe(guard.minTip(), guard.MIN_TIP_LOW(), "minimum tip >= 0.05");
        assertLe(guard.minTip(), guard.MIN_TIP_HIGH(), "minimum tip <= 1.00");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_aStrangerCannotEditSettings() public view {
        assertFalse(handler.strangerEdited(), "no stranger settings call succeeded");
        TutelaGuard.Rule memory rule = guard.ruleOf(borrower);
        assertEq(rule.trigger, ruleAtStart.trigger, "trigger unchanged");
        assertEq(rule.target, ruleAtStart.target, "target unchanged");
        assertEq(rule.guardedStock, ruleAtStart.guardedStock, "stock unchanged");
        assertTrue(rule.active, "still on");
    }

    /// forge-config: default.invariant.runs = 16
    /// forge-config: default.invariant.depth = 12
    /// forge-config: default.invariant.fail-on-revert = false
    /// forge-config: deep.invariant.runs = 64
    /// forge-config: deep.invariant.depth = 32
    function invariant_repaidPerWindowNeverAboveTheCap() public view {
        assertFalse(handler.budgetBroken(), "every window held at most the cap");
        assertFalse(handler.cooldownBroken(), "no protect inside a full cooldown");
        assertLe(guard.budgetOf(borrower).repaidInWindow, CAP, "the stored window too");
    }

    /// The shrunk sequence from a 64 x 32 run: three price moves put the loan at 0.996, then a no-tip call of
    /// 122.99 USDC raises the health factor (to 0.997) but not to 1, so Aave would refuse the withdraw. The preview
    /// and protect both refuse first with HealthStaysUnderOne(CallerAmount, ...).
    function test_previewRefuses_whenTheCallerAmountLeavesTheLoanUnderOne() public {
        handler.movePrice(25000000);
        handler.movePrice(27479094099516528805927983792856104607503830910370644346288792744035090310);
        handler.movePrice(21261);
        _assertRefusedUnderOne(TutelaGuard.RepayLimit.CallerAmount, true, 122_986_688);
    }

    /// The handler's protect works on the starting loan, so the runs reach the money path.
    function test_handler_protectSucceedsOnTheStartingLoan() public {
        handler.protect(0, false, 1_500e6);
        assertEq(handler.protects(), 1, "one protect");
        assertGt(handler.withdrawn(), 0, "stock withdrawn");
        assertEq(handler.repaidInWindow(), 1_500e6, "the window counts the repay");
        assertFalse(handler.budgetBroken(), "budget kept");
    }
}
