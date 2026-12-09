// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ICLPool} from "../src/AerodromeCL.sol";
import {ITakerPermits, SetUserPositionManagers, WithdrawPermit} from "../src/AavePermits.sol";
import {IGiver, ISpokeOracle} from "../src/AaveV4Money.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {GuardFork} from "./GuardFork.sol";
import {ReentrantStockToken} from "./ReentrantStockToken.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Protect with the real sale: an exact-output swap on the stock's fixed Aerodrome pool, the unsold stock
/// supplied back through the Giver, then the payout and the receipt. The stock tokens are the fork stand-in;
/// the pools' price, liquidity, fee and history are the real pool state (FORK_FACTS.md, Pools).
interface IPoolSlot0 {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool);
}

/// Test only: sells stand-in stock into a pool until its price reaches a limit (stock cheaper in USDC).
contract PoolPricePusher {
    function sellStockUntil(ICLPool pool, uint160 sqrtPriceLimitX96) external {
        pool.swap(address(this), false, type(int128).max, sqrtPriceLimitX96, "");
    }

    function uniswapV3SwapCallback(int256, int256 stockDelta, bytes calldata) external {
        if (stockDelta > 0) StandInStockToken(ICLPool(msg.sender).token1()).mint(msg.sender, uint256(stockDelta));
    }
}

/// Test only: a contract with a pool's two token reads and nothing else.
contract PoolTokensStandIn {
    address public token0;
    address public token1;

    constructor(address token0_, address token1_) {
        token0 = token0_;
        token1 = token1_;
    }
}

contract TutelaGuardSaleForkTest is GuardFork {
    /// Whole-stock prices from $1 (tick 46,054) to $100,000 (tick -69,078): stock units per USDC unit = 100 / price.
    int256 constant MIN_TICK = -69_078;
    int256 constant MAX_TICK = 46_054;
    bytes32 constant RECEIPT_TOPIC = keccak256(
        "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)"
    );
    bytes32 constant TRANSFER_TOPIC = keccak256("Transfer(address,address,uint256)");

    /// One receipt, decoded. Field order of spec 4.4.
    struct GuardReceipt {
        address borrower;
        uint256 stock;
        uint256 repay;
        uint256 stockWithdrawn;
        uint256 stockSold;
        uint256 stockResupplied;
        uint256 usdcReceived;
        uint256 oraclePrice;
        uint256 twapPrice;
        uint256 floorPrice;
        uint256 fee;
        uint256 tip;
        uint256 healthFactorBefore;
        uint256 healthFactorAfter;
        address caller;
    }

    // ---------------------------------------------------------------- sale and leftover (R4, R49)

    /// Also the fork check of spec 4.4: supply on behalf through the Giver works inside the protect call (with the
    /// stand-in token). When it fails, the rest goes to the borrower's wallet (TutelaGuardResupplyFallback.t.sol).
    function test_protect_sellsExactlyTheNeedOnThePool_andPutsTheRestBackInTheLoan() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        address pool = guard.pool(NVDAC);
        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        uint256 poolUsdcBefore = _usdcOf(pool);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 debtBefore = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        assertEq(poolUsdcBefore - _usdcOf(pool), plan.need, "the pool paid exactly the need");
        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        assertGt(sold, 0, "sold stock to the pool");
        assertLt(sold, plan.slice, "sold less than the slice");
        assertEq(
            suppliedBefore - LOAN.getUserSuppliedAssets(NVDAC, borrower), sold, "only the sold stock left the loan"
        );
        assertApproxEqAbs(debtBefore - LOAN.getUserTotalDebt(USDC_RESERVE, borrower), plan.repay, 1, "repaid");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// The oracle sits above the pool by more than the band, so the floor is above what the pool pays: the pool
    /// asks for more stock than the floor allows and the whole call reverts with nothing changed.
    function test_protect_oversellAttempt_revertsWithNothingChanged() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        _nvdacOracleAtTwapTimes(10_500);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 allowance = _allowanceLeft(NVDAC);

        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "stock unchanged");
        assertEq(_allowanceLeft(NVDAC), allowance, "allowance unchanged");
    }

    /// R26, R52: the highest oracle price at which protect still sells puts the floor exactly at the pool's
    /// price for the need: the sale uses the whole slice, nothing is resupplied, and Morpho, the fee and the tip
    /// are all paid. One price unit higher, the pool asks for one stock unit more than the floor allows.
    function test_protect_saleExactlyAtTheFloor_usesTheWholeSlice_andPaysMorphoFeeAndTip() public {
        // A 50 USDC repay: fee 0.05 and tip 0.10 USDC differ, so a swap of the two would show.
        _guardedNvdacBesideFallingAaplc(50e6);
        uint256 twapEquivalent = _nvdacOracleAtTwapTimes(10_000);
        uint256 low = twapEquivalent * 9_900 / 10_000;
        uint256 high = twapEquivalent * 10_500 / 10_000;
        assertTrue(_protectSucceedsAt(low), "sells below the boundary");
        assertFalse(_protectSucceedsAt(high), "refuses above the boundary");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            if (_protectSucceedsAt(mid)) low = mid;
            else high = mid;
        }

        _mockNvdacOracle(high);
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        _mockNvdacOracle(low);
        uint256 feeBefore = _usdcOf(feeRecipient);
        uint256 keeperBefore = _usdcOf(keeper);
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        GuardReceipt memory r = _receipt();

        assertEq(r.repay, 50e6, "the slice cap set the repay");
        assertEq(r.stockSold, r.stockWithdrawn, "the sale used the whole slice");
        assertEq(r.stockResupplied, 0, "nothing left to resupply");
        assertEq(_usdcOf(feeRecipient) - feeBefore, 0.05e6, "fee: 0.1% of 50 USDC");
        assertEq(_usdcOf(keeper) - keeperBefore, 0.1e6, "tip: the 0.10 USDC minimum");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// R52, R4: the slice (the withdraw and the sale's maximum stock input) is the need at the floor price
    /// rounded up to the next stock unit, on several loan sizes; at least one division is not exact, so the
    /// rounding direction shows.
    function test_slice_isTheNeedAtTheFloorPrice_roundedUp() public {
        uint256[4] memory amounts = [uint256(100e8), 7e8, 3_333e6, 1_234_567_891];
        uint256 inexact;
        for (uint256 i; i < amounts.length; i++) {
            // Each case starts with no oracle mock from the one before.
            vm.clearMockedCalls();
            (borrower, borrowerKey) = makeAddrAndKey(string.concat("sliceBorrower", vm.toString(i)));
            _openLoan(NVDAC, amounts[i], 1.5e18);
            _setup(NVDAC, type(uint256).max);
            _priceFallsTo(NVDAC, 1.1e18);
            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);

            // Stock units for the need: need (6 decimals) x 1e8 x 1e18 / (floor price x 1e6).
            uint256 stockTimesFloor = plan.need * 1e8 * 1e18;
            uint256 floorUnits = plan.floorPrice * 1e6;
            if (stockTimesFloor % floorUnits != 0) inexact++;
            assertEq(plan.slice, Math.ceilDiv(stockTimesFloor, floorUnits), "slice = ceil(need / floor price)");
            assertGe(plan.slice * floorUnits, stockTimesFloor, "the slice raises the need at the floor");
            assertLt((plan.slice - 1) * floorUnits, stockTimesFloor, "one unit less would not");
        }
        assertGt(inexact, 0, "at least one division is not exact");
    }

    /// R49: the guard's sale works on all 8 pools of the CL factory.
    function test_protect_onEveryStockPool_sellsTheNeedAndHoldsNothing() public {
        for (uint256 stock; stock < 9; stock++) {
            if (stock == USDC_RESERVE) continue;
            (borrower, borrowerKey) = makeAddrAndKey(string.concat("borrower", vm.toString(stock)));
            uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
            // About $10,000 of the stock.
            _openLoan(stock, 10_000e8 * 1e8 / price, 1.5e18);
            _setup(stock, type(uint256).max);
            _priceFallsTo(stock, 1.1e18);
            address pool = guard.pool(stock);
            uint256 poolUsdcBefore = _usdcOf(pool);
            uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;

            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
            vm.prank(keeper);
            guard.protect(borrower, false, type(uint256).max);

            assertEq(poolUsdcBefore - _usdcOf(pool), plan.need, "the pool paid exactly the need");
            assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "health factor rises");
            _assertGuardHoldsNothing(stock);
        }
    }

    // ---------------------------------------------------------------- payout (R43)

    /// Payout order after the sale: Morpho takes the flash loan back, then the fee, the tip, and the USDC left
    /// over to the borrower. Here 0.5 USDC sent to the guard before the call is the left-over USDC. A 50 USDC
    /// repay gives four distinct amounts: 50, 0.05, 0.10 and 0.5 USDC.
    function test_payout_inOrder_morphoFeeTipThenDustToTheBorrower_andTheGuardHoldsNothing() public {
        _guardedNvdacBesideFallingAaplc(50e6);
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(address(guard), 0.5e6), "stray USDC on the guard");
        uint256 borrowerBefore = _usdcOf(borrower);

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (address[] memory to, uint256[] memory amount, uint256 n) = _payoutsAfterTheSale(vm.getRecordedLogs());

        assertEq(n, 4, "four payouts after the sale");
        assertEq(to[0], MORPHO, "1: Morpho");
        assertEq(amount[0], 50e6, "Morpho gets the flash loan back");
        assertEq(to[1], feeRecipient, "2: fee");
        assertEq(amount[1], 0.05e6, "fee 0.1% of the repay");
        assertEq(to[2], keeper, "3: tip to the caller");
        assertEq(amount[2], 0.1e6, "tip: the 0.10 USDC minimum");
        assertEq(to[3], borrower, "4: left-over USDC to the borrower");
        assertEq(amount[3], 0.5e6, "the left-over USDC");
        assertEq(_usdcOf(borrower) - borrowerBefore, 0.5e6, "the borrower gets the left-over USDC");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// R43, fee 0: the owner lowers the fee to 0, so protect skips the fee transfer. The rest of the payout keeps
    /// its order: Morpho, the tip, then the left-over USDC (0.5 USDC sent to the guard before the call).
    function test_feeLoweredToZero_skipsTheFeeTransfer_andKeepsThePayoutOrder() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        vm.prank(deployer);
        guard.lowerFee(0);
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(address(guard), 0.5e6), "stray USDC on the guard");
        uint256 feeRecipientBefore = _usdcOf(feeRecipient);
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).fee, 0, "no fee planned");

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (address[] memory to, uint256[] memory amount, uint256 n) = _payoutsAfterTheSale(vm.getRecordedLogs());

        assertEq(n, 3, "three payouts after the sale");
        assertEq(to[0], MORPHO, "1: Morpho");
        assertEq(amount[0], 1_000e6, "Morpho gets the flash loan back");
        assertEq(to[1], keeper, "2: tip to the caller");
        assertEq(amount[1], 1e6, "tip 0.1% of the repay");
        assertEq(to[2], borrower, "3: left-over USDC to the borrower");
        assertEq(amount[2], 0.5e6, "the left-over USDC");
        assertEq(_usdcOf(feeRecipient), feeRecipientBefore, "no fee transfer");
        _assertGuardHoldsNothing(NVDAC);
    }

    function test_lowerFee_isUsedByTheNextProtect() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        vm.prank(deployer);
        guard.lowerFee(5);
        uint256 before = _usdcOf(feeRecipient);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(_usdcOf(feeRecipient) - before, 0.5e6, "0.05% of 1,000 USDC");
    }

    function test_fee_startsAtTenBps() public view {
        assertEq(guard.feeBps(), 10, "0.1%");
    }

    function test_lowerFee_aRaise_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.FeeNotLowered.selector, 10, 11));
        vm.prank(deployer);
        guard.lowerFee(11);

        vm.prank(deployer);
        guard.lowerFee(5);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.FeeNotLowered.selector, 5, 6));
        vm.prank(deployer);
        guard.lowerFee(6);
        assertEq(guard.feeBps(), 5, "unchanged");
    }

    /// Setting the same value is accepted and changes nothing, so a repeated owner call is harmless.
    function test_lowerFee_toTheSameValue_isAcceptedAndChangesNothing() public {
        vm.prank(deployer);
        guard.lowerFee(10);
        assertEq(guard.feeBps(), 10, "unchanged");
    }

    function test_lowerFee_byAnyoneButTheOwner_reverts() public {
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, keeper));
        vm.prank(keeper);
        guard.lowerFee(0);
        assertEq(guard.feeBps(), 10, "unchanged");
    }

    function test_fee_roundsDown() public {
        _guardedNvdacBesideFallingAaplc(5_999_999);
        uint256 before = _usdcOf(feeRecipient);
        vm.prank(keeper);
        guard.protect(borrower, true, type(uint256).max);
        assertEq(_usdcOf(feeRecipient) - before, 5_999, "0.1% of 5.999999 USDC, rounded down");
    }

    // ---------------------------------------------------------------- tip (R28)

    function test_tip_isTheShareOfTheRepay_betweenTheMinimumAndTheCeiling() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        assertEq(_tipPaid(false), 1e6, "0.1% of 1,000 USDC");
    }

    function test_tip_isTheCeiling_onALargeRepay() public {
        _guardedNvdacBesideFallingAaplc(100_000e6);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).repay, 25_000e6, "a repay above 25,000 USDC");
        assertEq(_tipPaid(false), 25e6, "0.1% of the repay is above 25 USDC, held to the 25 USDC ceiling");
    }

    function test_tip_isTheMinimum_onASmallRepay() public {
        _guardedNvdacBesideFallingAaplc(50e6);
        assertEq(_tipPaid(false), 0.1e6, "0.1% of 50 USDC is 0.05, raised to the 0.10 minimum");
    }

    /// Under 5 USDC of repay the X% limit (2%) takes the tip below the minimum tip.
    function test_tip_isHeldToTwoPercent_onATinyRepay() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 1.14e18);
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertLt(plan.repay, 5e6, "a repay under 5 USDC");
        uint256 tip = _tipPaid(false);
        assertLt(tip, 0.1e6, "under the minimum tip");
        assertEq(tip, plan.repay / 50, "2% of the repay");
    }

    function test_tip_zeroOnRequest_paysTheCallerNothing() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        assertEq(_tipPaid(true), 0, "no tip");
    }

    // ---------------------------------------------------------------- small loans (R10)

    function test_twentyDollarLoan_isProtected_withATip() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 1.14e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGe(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, "at or above the target");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "rises");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// R10 zero-tip path and R39 on a realistic fall: the pool falls with the oracle (its TWAP and its fee follow),
    /// so the floor sits near the oracle. A $20 loan at 0.85 whose repay to target would leave under $5 of debt
    /// is repaid in full. With the slice cap just under the live debt the dust rule cannot apply, which shows the
    /// repay to target and the dust it would leave.
    function test_dustRule_twentyDollarLoan_poolFallsWithOracle_repaysInFull() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        guard = _deployGuard(_caps(19e6));
        // About $30 of NVDAc against $20 of debt: health factor about 1.05.
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        TutelaGuard.Plan memory toTarget = guard.previewProtect(borrower, true, type(uint256).max);
        assertApproxEqRel(toTarget.twapPrice, toTarget.oraclePrice, 0.001e18, "the TWAP followed the oracle");
        assertLt(toTarget.repay, 19e6, "under the cap: the repay to target");
        assertLt(liveDebt - toTarget.repay, 5e6, "the repay to target would leave under $5");

        guard = _deployGuard(_caps(TEST_SLICE_CAP));
        _setup(NVDAC, type(uint256).max);
        assertEq(guard.previewProtect(borrower, true, type(uint256).max).repay, liveDebt, "repays the live debt");
        uint256 keeperBefore = _usdcOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, true, type(uint256).max);

        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 0, "debt repaid in full");
        assertEq(_usdcOf(keeper), keeperBefore, "zero tip");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// The caller's amount is a hard ceiling over the dust rule: where the dust rule would repay the whole $20 debt,
    /// a caller amount of $12.34 repays $12.34 and leaves the rest of the debt.
    function test_dustRule_callerAmountUnderTheLiveDebt_repaysOnlyTheCallerAmount() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        assertEq(
            guard.previewProtect(borrower, true, type(uint256).max).repay,
            liveDebt,
            "with no caller limit the dust rule repays all"
        );

        vm.prank(keeper);
        guard.protect(borrower, true, 12.34e6);
        // The spoke rounds the repaid debt shares down, so up to 1 unit (1e-6 USDC) more debt can stay.
        assertApproxEqAbs(
            LOAN.getUserTotalDebt(USDC_RESERVE, borrower), liveDebt - 12.34e6, 1, "repaid only the caller amount"
        );
        _assertGuardHoldsNothing(NVDAC);
    }

    /// The caller's amount is a hard ceiling over the dust rule even where it leaves less than the minimum repay:
    /// on the $20 debt the guard's own plan repays it all, a caller amount $3.21 under that repays only the
    /// caller amount. Nothing is stranded: when the loan falls under the trigger again, the next protect repays the
    /// small debt in full through the full-debt exception of the minimum repay.
    function test_dustRule_callerAmountJustUnderTheFullRepay_leavesASmallDebt_thatTheNextProtectClears() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 toTarget = guard.previewProtect(borrower, true, liveDebt - 5e6).repay;
        assertEq(guard.previewProtect(borrower, true, type(uint256).max).repay, liveDebt, "the dust rule repays all");
        uint256 maxRepay = liveDebt - 3.21e6;
        assertGt(maxRepay, toTarget, "the caller amount is over the repay to target: only the dust rule is cut");
        assertEq(guard.previewProtect(borrower, true, maxRepay).repay, maxRepay, "preview: the caller amount");

        vm.prank(keeper);
        guard.protect(borrower, true, maxRepay);
        uint256 leftover = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        // The spoke rounds the repaid debt shares down, so up to 1 unit (1e-6 USDC) more debt can stay.
        assertApproxEqAbs(leftover, 3.21e6, 1, "repaid only the caller amount");
        assertLt(leftover, guard.MIN_REPAY(), "the debt left is under the minimum repay");

        // That repay took the loan above its target, so the full cooldown runs first.
        assertGt(guard.budgetOf(borrower).cooldownEnds, block.timestamp, "full cooldown");
        vm.warp(guard.budgetOf(borrower).cooldownEnds);
        leftover = LOAN.getUserTotalDebt(USDC_RESERVE, borrower); // with the cooldown's interest
        _priceFallsTo(NVDAC, 0.9e18);
        _poolFollowsOracle(NVDAC);
        TutelaGuard.Plan memory clear = guard.previewProtect(borrower, true, 7.77e6);
        assertEq(clear.repay, leftover, "the full-debt exception: repay equals the live debt");
        vm.prank(keeper);
        guard.protect(borrower, true, 7.77e6);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 0, "the next protect cleared the small debt");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// On the dust-rule path the guard's repay is the whole $20 debt. A caller amount above it is uncut and pays the
    /// minimum tip; one under it (but over the repay to target) is cut and pays the share. Previews agree.
    function test_dustRule_tip_amountAboveTheFullRepayIsUncut_underItIsCut() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).repay, liveDebt, "the dust rule repays all");

        TutelaGuard.Plan memory uncut = guard.previewProtect(borrower, false, liveDebt + 1.23e6);
        assertEq(uncut.repay, liveDebt, "uncut: the whole debt");
        assertEq(uncut.tip, guard.minTip(), "uncut: the minimum tip");
        uint256 snap = vm.snapshotState();
        uint256 before = IERC20(USDC).balanceOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, false, liveDebt + 1.23e6);
        assertEq(IERC20(USDC).balanceOf(keeper) - before, uncut.tip, "protect pays the preview's tip");
        vm.revertToState(snap);

        uint256 cutAmount = liveDebt - 3.21e6;
        TutelaGuard.Plan memory cut = guard.previewProtect(borrower, false, cutAmount);
        assertEq(cut.repay, cutAmount, "cut: the caller amount");
        assertEq(cut.tip, cutAmount * 10 / 10_000, "cut: the share, no minimum");
        before = IERC20(USDC).balanceOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, false, cutAmount);
        assertEq(IERC20(USDC).balanceOf(keeper) - before, cut.tip, "protect pays the preview's tip");
    }

    /// Covers: own repay under the budget left.
    /// Dust path at the edge: an amount equal to the guard's repay (the whole debt) is uncut and pays the minimum
    /// tip; one unit under it is cut and pays the share.
    function test_dustRule_tip_amountEqualToTheFullRepayIsUncut_oneUnitUnderIsCut() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).repay, liveDebt, "the dust rule repays all");
        uint256 snap = vm.snapshotState();
        assertEq(_keeperTip(liveDebt), guard.minTip(), "equal: uncut");
        vm.revertToState(snap);
        assertEq(_keeperTip(liveDebt - 1), (liveDebt - 1) / 1_000, "one unit under: cut, the share");
    }

    /// Covers: tiny remainder. Boundary pin: a 1 USDC debt with the slice cap lowered to that debt, so the budget
    /// left is 1 USDC. A stranger's call for the budget left is uncut, and its tip is held to X% (2%): 0.020000 USDC,
    /// not the minimum tip. A remainder this small is only allowed when it is the full debt.
    function test_fullDebt_tip_tinyBudgetLeft_callForItIsUncut_tipIsTwoPercent() public {
        address stranger = makeAddr("stranger");
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 2e8 * 1e8 / price);
        _borrowExactly(1e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        // The spoke adds the borrow's first interest unit, so the debt is 1 USDC plus at most 1 unit.
        assertApproxEqAbs(liveDebt, 1e6, 1, "a 1 USDC debt");
        vm.prank(deployer);
        guard.lowerSliceCap(NVDAC, liveDebt);
        uint256 left = guard.budgetLeft(borrower);
        assertEq(left, liveDebt, "1 USDC of budget left");
        uint256 previewTip = guard.previewProtect(borrower, false, left).tip;
        uint256 before = IERC20(USDC).balanceOf(stranger);
        vm.prank(stranger);
        guard.protect(borrower, false, left);
        uint256 tip = IERC20(USDC).balanceOf(stranger) - before;
        assertEq(tip, 20_000, "uncut, held to 2%: 0.020000 USDC");
        assertEq(previewTip, tip, "the preview's tip is the tip paid");
        assertEq(guard.budgetLeft(borrower), 0, "nothing left");
    }

    /// Covers: own repay under the budget left (the full debt, an exception to the minimum repay).
    /// Full-debt path: a debt under the minimum repay is repaid in full. The amount equal to it is uncut (its tip is
    /// the X% bound, 2% of the debt); one unit under it is refused by the minimum repay, by protect and preview alike.
    function test_fullDebt_tip_amountEqualToTheDebtIsUncut_oneUnitUnderIsRefused() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 6e8 * 1e8 / price);
        _borrowExactly(3.5e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        assertLt(liveDebt, guard.MIN_REPAY(), "a debt under the minimum repay");
        assertEq(guard.previewProtect(borrower, false, type(uint256).max).repay, liveDebt, "repaid in full");

        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.RepayBelowMinimum.selector, liveDebt - 1, liveDebt);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, liveDebt - 1);
        vm.expectRevert(refusal);
        vm.prank(keeper);
        guard.protect(borrower, false, liveDebt - 1);
        assertEq(_keeperTip(liveDebt), liveDebt * 200 / 10_000, "equal: uncut, 2% of the debt");
    }

    /// One protect by the keeper with the caller amount `maxRepay`; checks that the preview's tip is the tip paid and
    /// returns it.
    function _keeperTip(uint256 maxRepay) internal returns (uint256 tip) {
        uint256 previewTip = guard.previewProtect(borrower, false, maxRepay).tip;
        uint256 before = IERC20(USDC).balanceOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, false, maxRepay);
        tip = IERC20(USDC).balanceOf(keeper) - before;
        assertEq(tip, previewTip, "the preview's tip is the tip paid");
    }

    /// The dust rule at its edge: the live debt is exactly the slice cap. A debt at the cap still counts as one
    /// the cap can clear, so protect repays it in full instead of leaving under $5.
    function test_dustRule_liveDebtExactlyAtTheCap_repaysInFull() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        guard = _deployGuard(_caps(liveDebt));
        _setup(NVDAC, type(uint256).max);

        assertEq(guard.sliceCap(NVDAC), liveDebt, "the cap is exactly the live debt");
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, true, type(uint256).max);
        assertEq(plan.repay, liveDebt, "repays the live debt at the cap");
        vm.prank(keeper);
        guard.protect(borrower, true, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 0, "debt repaid in full");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// The dust rule needs the full withdrawal for the live debt to fit the allowance left. Here the allowance fits a
    /// repay about $1 under the live debt: the dust rule stays off, and protect repays its own repay (the repay to
    /// target, which leaves under $5) inside the allowance instead of reverting on a withdrawal above it.
    function test_dustRule_allowanceUnderTheLiveDebtsWithdrawal_repaysTheRepayToTarget() public {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC);
        _supply(NVDAC, 30e8 * 1e8 / price);
        _borrowExactly(20e6);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 0.85e18);
        _poolFollowsOracle(NVDAC);
        uint256 liveDebt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        TutelaGuard.Plan memory full = guard.previewProtect(borrower, true, type(uint256).max);
        assertEq(full.repay, liveDebt, "with room, the dust rule repays all");

        // Stock for the need of a repay $1 under the live debt (zero tip: repay plus the 0.1% fee) at the floor.
        uint256 need = (liveDebt - 1e6) * 10_010 / 10_000;
        _topUp(NVDAC, need * 1e8 * 1e18 / (full.floorPrice * 1e6));
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, true, type(uint256).max);
        assertLt(plan.repay, liveDebt - 1e6, "the dust rule is off: under the allowance's repay");
        assertGt(plan.repay, liveDebt - 5e6, "a repay that leaves under $5, where the dust rule would act");
        assertLe(plan.slice, _allowanceLeft(NVDAC), "inside the allowance");
        vm.prank(keeper);
        guard.protect(borrower, true, type(uint256).max);
        assertApproxEqAbs(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), liveDebt - plan.repay, 1, "repaid the plan");
        _assertGuardHoldsNothing(NVDAC);
    }

    // ---------------------------------------------------------------- the TWAP price (floor rounding)

    /// The guard's TWAP price for a mean tick against an independent reference: 1.0001^n by n plain
    /// multiplications at 36 decimals, rounded down and up, which brackets the exact value within a few wei.
    /// The pool's history is mocked to the tick; the rest (0 to 59) checks the mean tick rounds toward negative
    /// infinity. The guard's price is never below the exact price (the floor never rounds against the borrower)
    /// and at most 1e-18 relative (plus 1 wei) above it. Tick range: whole-stock prices $1 to $100,000.
    /// forge-config: default.fuzz.runs = 64
    function testFuzz_twapPrice_matchesTheTickPower_andNeverRoundsDown(int256 tick, uint256 rest) public {
        tick = bound(tick, MIN_TICK, MAX_TICK);
        rest = bound(rest, 0, 59);
        _guardedNvdacBesideFallingAaplc(1_000e6);
        int56[] memory cumulatives = new int56[](2);
        cumulatives[1] = int56(tick * 60 + int256(rest));
        // The fee module reads the same history, so the mocked tick would move the fee; keep the fee read at its
        // value now, as this test is about the TWAP price only.
        address pool = guard.pool(NVDAC);
        (bool ok, bytes memory fee) = pool.call(abi.encodeWithSignature("fee()"));
        assertTrue(ok, "fee read");
        vm.mockCall(pool, abi.encodeWithSignature("fee()"), fee);
        vm.mockCall(
            guard.pool(NVDAC),
            abi.encodeWithSelector(ICLPool.observe.selector),
            abi.encode(cumulatives, new uint160[](2))
        );

        uint256 got = guard.previewProtect(borrower, false, type(uint256).max).twapPrice;

        (uint256 low, uint256 high) = _usdcPerStockBounds(-tick);
        assertLe(high - low, high / 1e30 + 2, "the reference brackets the exact price within a few wei");
        assertGe(got, high, "never below the exact price");
        assertLe(got, high + high / 1e18 + 1, "within 1e-18 relative of the exact price");
    }

    /// The fuzzed tick range covers every pool's tick today.
    function test_everyPoolTickToday_isInsideTheFuzzedRange() public view {
        for (uint256 stock; stock < 9; stock++) {
            if (stock == USDC_RESERVE) continue;
            (, int24 tick,,,,) = IPoolSlot0(guard.pool(stock)).slot0();
            assertGe(tick, MIN_TICK, "above $100,000 per stock");
            assertLe(tick, MAX_TICK, "below $1 per stock");
        }
    }

    // ---------------------------------------------------------------- receipt (R30)

    /// Every field has its own value: a 50 USDC repay gives fee 0.05 and tip 0.10 USDC, some stock goes back so
    /// withdrawn, sold and resupplied differ, and the three prices and two health factors differ.
    function test_receipt_carriesEveryFieldOfTheProtect() public {
        _guardedNvdacBesideFallingAaplc(50e6);
        address pool = guard.pool(NVDAC);
        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        uint256 poolUsdcBefore = _usdcOf(pool);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        uint256 feeBefore = _usdcOf(feeRecipient);
        uint256 keeperBefore = _usdcOf(keeper);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 oraclePrice =
            Math.mulDiv(oracle.getReservePrice(NVDAC), 1e18, oracle.getReservePrice(USDC_RESERVE), Math.Rounding.Ceil);

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        GuardReceipt memory r = _receipt();

        assertEq(r.borrower, borrower, "borrower");
        assertEq(r.stock, NVDAC, "stock");
        assertEq(r.repay, 50e6, "repay");
        assertGt(r.stockResupplied, 0, "some stock went back");
        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        assertEq(r.stockSold, sold, "stock sold = what the pool got");
        assertEq(r.stockWithdrawn - r.stockResupplied, sold, "withdrawn - resupplied = sold");
        assertEq(
            suppliedBefore - LOAN.getUserSuppliedAssets(NVDAC, borrower), sold, "the loan lost only the sold stock"
        );
        assertEq(r.usdcReceived, poolUsdcBefore - _usdcOf(pool), "USDC received = what the pool paid");
        assertEq(r.usdcReceived, 50.15e6, "repay + fee + tip");
        assertEq(r.oraclePrice, oraclePrice, "oracle price, USDC per stock, rounded up");
        assertGt(r.twapPrice, r.oraclePrice, "the pool's TWAP is above the fallen oracle");
        assertEq(r.floorPrice, Math.ceilDiv(r.twapPrice * 9_750, 10_000), "floor = max(oracle, TWAP) less 2.5%");
        assertGe(r.usdcReceived * 1e8 * 1e18 / (r.stockSold * 1e6), r.floorPrice, "sold at or above the floor");
        assertEq(r.fee, 0.05e6, "fee: 0.1% of 50 USDC");
        assertEq(r.tip, 0.1e6, "tip: the 0.10 USDC minimum");
        assertEq(r.fee, _usdcOf(feeRecipient) - feeBefore, "fee paid");
        assertEq(r.tip, _usdcOf(keeper) - keeperBefore, "tip paid");
        assertEq(r.healthFactorBefore, hfBefore, "health factor before");
        assertGt(r.healthFactorAfter, r.healthFactorBefore, "the health factor rose");
        assertEq(r.healthFactorAfter, LOAN.getUserAccountData(borrower).healthFactor, "health factor after");
        assertEq(r.caller, keeper, "caller");
    }

    /// R30 (gate round 3 proof): fee and tip have different values, and each receipt field carries its own.
    function test_receipt_feeAndTipDiffer_eachFieldIsItsOwnAmount() public {
        _guardedNvdacBesideFallingAaplc(50e6);
        uint256 feeBefore = _usdcOf(feeRecipient);
        uint256 keeperBefore = _usdcOf(keeper);
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        GuardReceipt memory r = _receipt();
        assertEq(r.fee, 0.05e6, "fee field");
        assertEq(r.tip, 0.1e6, "tip field");
        assertEq(r.fee, _usdcOf(feeRecipient) - feeBefore, "fee paid");
        assertEq(r.tip, _usdcOf(keeper) - keeperBefore, "tip paid");
    }

    // ---------------------------------------------------------------- guards on the money path (R12, R31)

    function test_swapCallback_fromAStranger_reverts() public {
        vm.expectRevert(TutelaGuard.NotThePool.selector);
        vm.prank(keeper);
        guard.uniswapV3SwapCallback(0, 1, abi.encode(uint256(1)));
    }

    function test_swapCallback_fromThePoolOutsideASale_reverts() public {
        address pool = guard.pool(NVDAC);
        vm.expectRevert(TutelaGuard.NotThePool.selector);
        vm.prank(pool);
        guard.uniswapV3SwapCallback(0, 1, abi.encode(uint256(1)));
    }

    function test_morphoCallback_direct_reverts() public {
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(keeper);
        guard.onMorphoFlashLoan(1e6, "");
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(MORPHO);
        guard.onMorphoFlashLoan(1e6, "");
    }

    /// A stock token that calls protect again while the guard moves it: the inner call is refused.
    function test_protect_reenteredDuringTheSale_reverts() public {
        _hostileGuardedLoan(ReentrantStockToken.Reentry.Protect);
        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// R12 (gate round 3 proof): a hostile token calls the Morpho callback while protect runs (the reentrancy
    /// guard is entered): the callback still refuses a sender that is not Morpho.
    function test_morphoCallback_fromAHostileTokenDuringProtect_reverts() public {
        _hostileGuardedLoan(ReentrantStockToken.Reentry.MorphoCallback);
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// R12 (gate round 3 proof): a hostile token calls the swap callback while a sale is in progress: only the
    /// sale's pool may call it.
    function test_swapCallback_fromAHostileTokenDuringTheSale_reverts() public {
        _hostileGuardedLoan(ReentrantStockToken.Reentry.SwapCallback);
        vm.expectRevert(TutelaGuard.NotThePool.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// A loan with AAPLc and NVDAc, NVDAc guarded: protect never withdraws or sells AAPLc.
    function test_protect_onAMultiStockLoan_neverTouchesTheUnguardedStock() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        uint256 aaplcSupplied = LOAN.getUserSuppliedAssets(AAPLC, borrower);
        address aaplcPool = guard.pool(AAPLC);
        uint256 aaplcPoolUsdc = _usdcOf(aaplcPool);
        uint256 nvdacSupplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);

        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        assertEq(LOAN.getUserSuppliedAssets(AAPLC, borrower), aaplcSupplied, "AAPLc untouched");
        assertEq(_usdcOf(aaplcPool), aaplcPoolUsdc, "AAPLc pool untouched");
        assertLt(LOAN.getUserSuppliedAssets(NVDAC, borrower), nvdacSupplied, "NVDAc sold");
        _assertGuardHoldsNothing(AAPLC);
        _assertGuardHoldsNothing(NVDAC);
    }

    // ---------------------------------------------------------------- deploy

    function test_constructor_refusesAPoolOfAnotherStock() public {
        address[9] memory pools = _pools();
        (pools[AAPLC], pools[NVDAC]) = (pools[NVDAC], pools[AAPLC]);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WrongPool.selector, AAPLC));
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), feeRecipient, deployer);
    }

    function test_constructor_refusesAPoolOnTheUsdcReserve() public {
        address[9] memory pools = _pools();
        pools[USDC_RESERVE] = pools[NVDAC];
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WrongPool.selector, USDC_RESERVE));
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), feeRecipient, deployer);
    }

    /// R49 (gate round 3 proof): a pool whose token1 is the stock but whose token0 is not USDC is refused.
    function test_constructor_refusesAPoolWhoseToken0IsNotUsdc() public {
        address[9] memory pools = _pools();
        pools[NVDAC] = address(new PoolTokensStandIn(address(0xBEEF), LOAN.getReserve(NVDAC).underlying));
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WrongPool.selector, NVDAC));
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), feeRecipient, deployer);
    }

    function test_constructor_refusesNoFeeRecipient() public {
        address[9] memory pools = _pools();
        vm.expectRevert(TutelaGuard.NoFeeRecipient.selector);
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), address(0), deployer);
    }

    // ---------------------------------------------------------------- Builder Code (R44)

    /// The Builder Code bytes from the shared config, appended to the calldata of Aave's spoke, Giver and Taker
    /// and of the guard: each call is accepted and does its work. The guard holds no Builder Code itself.
    function test_builderCodeBytesAppended_areAcceptedByAaveAndTheGuard() public {
        bytes memory code = bytes(vm.parseJsonString(vm.readFile("config/tutela.json"), ".builderCode.value"));
        assertGt(code.length, 0, "a Builder Code test value");
        StandInStockToken nvdac = _standIn(NVDAC);
        nvdac.mint(borrower, 100e8);

        vm.startPrank(borrower);
        nvdac.approve(SPOKE, 100e8);
        _callWith(SPOKE, abi.encodeCall(ISpoke.supply, (NVDAC, 100e8, borrower)), code);
        _callWith(SPOKE, abi.encodeCall(ISpoke.setUsingAsCollateral, (NVDAC, true, borrower)), code);
        _callWith(SPOKE, abi.encodeCall(ISpoke.borrow, (USDC_RESERVE, 5_000e6, borrower)), code);
        vm.stopPrank();
        assertApproxEqAbs(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 5_000e6, 2, "spoke borrow accepted");

        (SetUserPositionManagers memory m, WithdrawPermit memory p) = _setupMessages(NVDAC, 50e8);
        bytes memory setupCall = abi.encodeCall(
            TutelaGuard.setup, (m, _sign(_managersDigest(m)), p, _sign(_permitDigest(p)), 1.15e18, 1.25e18)
        );
        vm.prank(borrower);
        _callWith(address(guard), setupCall, code);
        assertTrue(guard.ruleOf(borrower).active, "guard setup accepted");

        vm.startPrank(borrower);
        IERC20(USDC).approve(GIVER, 1e6);
        _callWith(GIVER, abi.encodeCall(IGiver.repayOnBehalfOf, (SPOKE, USDC_RESERVE, 1e6, borrower)), code);
        vm.stopPrank();
        assertApproxEqAbs(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 4_999e6, 2, "Giver repay accepted");

        WithdrawPermit memory topUp = _permit(NVDAC, 60e8);
        vm.prank(borrower);
        _callWith(
            TAKER, abi.encodeCall(ITakerPermits.approveWithdrawWithSig, (topUp, _sign(_permitDigest(topUp)))), code
        );
        assertEq(_allowanceLeft(NVDAC), 60e8, "Taker permit accepted");

        _priceFallsTo(NVDAC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        _callWith(address(guard), abi.encodeCall(TutelaGuard.protect, (borrower, false, type(uint256).max)), code);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "guard protect accepted");
    }

    // ---------------------------------------------------------------- helpers

    /// A guarded NVDAc loan whose stock token is the hostile test token.
    function _hostileGuardedLoan(ReentrantStockToken.Reentry reentry) internal {
        ReentrantStockToken hostile = new ReentrantStockToken(guard, borrower, reentry);
        address token = LOAN.getReserve(NVDAC).underlying;
        vm.etch(token, address(hostile).code);
        ReentrantStockToken(token).mint(LOAN.getReserve(NVDAC).hub, 1e18);
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
    }

    /// Sells stand-in stock into the stock's pool until its price is the oracle's, then lets 150 s pass, so the
    /// 60 s TWAP and the fee module's 120 s mean tick both sit at the new price.
    function _poolFollowsOracle(uint256 stock) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        // Stock units per USDC unit = 100 x USDC price / stock price; sqrt price in Q96.
        uint160 sqrtPrice = uint160(
            Math.sqrt(Math.mulDiv(100 * oracle.getReservePrice(USDC_RESERVE), 1 << 192, oracle.getReservePrice(stock)))
        );
        PoolPricePusher pusher = new PoolPricePusher();
        pusher.sellStockUntil(ICLPool(guard.pool(stock)), sqrtPrice);
        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
    }

    /// USDC per whole stock (18 decimals) at 1.0001^exponent stock-price steps: 100e18 x 1.0001^exponent, as a
    /// lower and an upper bound. Plain repeated multiplication at 36 decimals, a method apart from the guard's.
    function _usdcPerStockBounds(int256 exponent) internal pure returns (uint256 low, uint256 high) {
        uint256 n = exponent < 0 ? uint256(-exponent) : uint256(exponent);
        uint256 down = 1e36;
        uint256 up = 1e36;
        for (uint256 i; i < n; i++) {
            down = down * 10_001 / 10_000;
            up = (up * 10_001 + 9_999) / 10_000;
        }
        if (exponent >= 0) {
            low = Math.mulDiv(down, 100e18, 1e36);
            high = Math.mulDiv(up, 100e18, 1e36, Math.Rounding.Ceil);
        } else {
            low = Math.mulDiv(100e18, 1e36, up);
            high = Math.mulDiv(100e18, 1e36, down, Math.Rounding.Ceil);
        }
    }

    /// A loan whose health factor falls by AAPLc while the guarded NVDAc keeps its oracle price, with the slice
    /// cap at `cap`, so the repay is exactly the cap and the NVDAc oracle can move without moving the repay.
    function _guardedNvdacBesideFallingAaplc(uint256 cap) internal {
        guard = _deployGuard(_caps(cap));
        _supply(AAPLC, 1_000e8);
        _supply(NVDAC, 200e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.05e18);
    }

    /// Mocks the NVDAc oracle at the pool's TWAP x `bps` / 10,000 (in the oracle's USD, 8 decimals) and returns
    /// the oracle price equal to the TWAP.
    function _nvdacOracleAtTwapTimes(uint256 bps) internal returns (uint256 twapEquivalent) {
        uint256 usdcPrice = ISpokeOracle(LOAN.ORACLE()).getReservePrice(USDC_RESERVE);
        twapEquivalent = guard.previewProtect(borrower, false, type(uint256).max).twapPrice * usdcPrice / 1e18;
        _mockNvdacOracle(twapEquivalent * bps / 10_000);
    }

    function _mockNvdacOracle(uint256 price) internal {
        vm.mockCall(LOAN.ORACLE(), abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)), abi.encode(price));
    }

    function _protectSucceedsAt(uint256 price) internal returns (bool ok) {
        uint256 snapshot = vm.snapshotState();
        _mockNvdacOracle(price);
        vm.prank(keeper);
        try guard.protect(borrower, false, type(uint256).max) {
            ok = true;
        } catch {}
        vm.revertToState(snapshot);
    }

    function _tipPaid(bool zeroTip) internal returns (uint256) {
        uint256 before = _usdcOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, zeroTip, type(uint256).max);
        return _usdcOf(keeper) - before;
    }

    function _receipt() internal view returns (GuardReceipt memory r) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            r.borrower = address(uint160(uint256(logs[i].topics[1])));
            r.stock = uint256(logs[i].topics[2]);
            r.caller = address(uint160(uint256(logs[i].topics[3])));
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            (r.repay, r.stockWithdrawn, r.stockSold, r.stockResupplied) = (f[0], f[1], f[2], f[3]);
            (r.usdcReceived, r.oraclePrice, r.twapPrice, r.floorPrice) = (f[4], f[5], f[6], f[7]);
            (r.fee, r.tip, r.healthFactorBefore, r.healthFactorAfter) = (f[8], f[9], f[10], f[11]);
        }
        assertEq(found, 1, "one receipt");
    }

    /// The USDC transfers out of the guard from the one to Morpho on: the payout after the sale.
    function _payoutsAfterTheSale(Vm.Log[] memory logs)
        internal
        view
        returns (address[] memory to, uint256[] memory amount, uint256 n)
    {
        to = new address[](logs.length);
        amount = new uint256[](logs.length);
        bool morphoSeen;
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            if (l.emitter != USDC || l.topics[0] != TRANSFER_TOPIC) continue;
            if (address(uint160(uint256(l.topics[1]))) != address(guard)) continue;
            address recipient = address(uint160(uint256(l.topics[2])));
            if (recipient == MORPHO) morphoSeen = true;
            if (!morphoSeen) continue;
            to[n] = recipient;
            amount[n] = abi.decode(l.data, (uint256));
            n++;
        }
    }

    function _callWith(address target, bytes memory data, bytes memory suffix) internal {
        (bool ok, bytes memory reason) = target.call(bytes.concat(data, suffix));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    function _assertGuardHoldsNothing(uint256 stock) internal view {
        assertEq(_usdcOf(address(guard)), 0, "guard holds no USDC");
        assertEq(IERC20(LOAN.getReserve(stock).underlying).balanceOf(address(guard)), 0, "guard holds no stock");
    }
}
