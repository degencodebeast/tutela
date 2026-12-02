// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {CollateralChecks} from "../src/CollateralChecks.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {FloorFork, ISpokeLiquidation} from "./FloorFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The floor, max(oracle, TWAP) x (1 - band ceiling), against pushes, an up-move, a wrong oracle, the Sunday reopen,
/// the slice caps and a steady fall, with the real sale on each stock's pool.
interface IFeeRead {
    /// Not declared view on these pools: it asks the factory's dynamic swap fee module.
    function fee() external returns (uint24);
}

contract TutelaGuardFloorForkTest is FloorFork {
    /// Lets `seconds_` pass, one block every 2 s.
    function _after(uint256 seconds_) internal {
        vm.warp(block.timestamp + seconds_);
        vm.roll(block.number + seconds_ / 2 + 1);
    }

    // ---------------------------------------------------------------- R5, R45: no spot, no push

    /// A trader pushes the pool down in the same transaction, below the floor: the TWAP does not move, so the floor
    /// does not move, and the pool cannot pay the need for the stock the floor allows.
    function test_inTransactionPushDown_doesNotMoveTheFloor_andTheSaleReverts() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        TutelaGuard.Plan memory before = guard.previewProtect(borrower, false, type(uint256).max);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(before.floorPrice * 99 / 100));
        TutelaGuard.Plan memory pushed = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(pushed.twapPrice, before.twapPrice, "the TWAP ignores the push");
        assertEq(pushed.floorPrice, before.floorPrice, "the floor ignores the push");

        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "nothing changed");
    }

    /// A pushed-up spot changes neither the floor nor the slice; the sale only needs less stock.
    function test_inTransactionPushUp_leavesTheFloorAndSlice_andSellsLessStock() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        TutelaGuard.Plan memory before = guard.previewProtect(borrower, false, type(uint256).max);
        uint256 soldUnpushed = _stockSoldByProtect();

        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 105 / 100));
        TutelaGuard.Plan memory pushed = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(pushed.floorPrice, before.floorPrice, "floor unchanged");
        assertEq(pushed.twapPrice, before.twapPrice, "TWAP unchanged");
        assertEq(pushed.slice, before.slice, "slice unchanged");
        uint256 soldPushed = _stockSoldByProtect();
        assertLt(soldPushed, soldUnpushed, "the higher pool price sells less stock");
    }

    // ---------------------------------------------------------------- R47: up-move, no oracle update

    /// The pool rises 4% with no oracle update; 30 s later the TWAP has caught up only part of the way. A trader
    /// then pushes the pool down in the protect transaction as far as protect still sells. The sale's price is at
    /// or above the floor, so the loss against the risen pool price is at most the TWAP lag plus the band ceiling.
    function test_upMoveWithNoOracleUpdate_sandwichTakesAtMostTheTwapLagPlusTheBand() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 104 / 100));
        vm.warp(block.timestamp + 30);
        vm.roll(block.number + 15);
        _priceFallsTo(AAPLC, 1.05e18);
        uint256 risen = _spot(NVDAC);
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertLt(plan.twapPrice, risen, "the TWAP lags the risen pool");
        assertGt(plan.twapPrice, plan.oraclePrice, "the TWAP sets the reference");

        // The lowest pool price a trader can push to with protect still selling (binary search on the push).
        uint256 low = plan.floorPrice * 90 / 100;
        uint256 high = risen;
        assertTrue(_sellsAfterPushTo(high), "sells with no push");
        assertFalse(_sellsAfterPushTo(low), "a push 10% under the floor stops the sale");
        while (high - low > risen / 100_000) {
            uint256 mid = (low + high) / 2;
            if (_sellsAfterPushTo(mid)) high = mid;
            else low = mid;
        }
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(high));
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();

        uint256 salePrice = usdcReceived * 1e8 * 1e18 / (stockSold * 1e6);
        assertGe(salePrice, plan.floorPrice, "sold at or above the floor");
        uint256 lagPpm = (risen - plan.twapPrice) * PPM / risen;
        uint256 lossPpm = (risen - salePrice) * PPM / risen;
        assertLe(lossPpm, lagPpm + CEILING_PPM, "loss <= TWAP lag + band ceiling");
        assertGt(lossPpm, lagPpm, "the push took more than the lag alone");
    }

    // ---------------------------------------------------------------- R33: wrong oracle without a pause

    /// A multiplier change the oracle has not followed: Aave's price reads 25% low with no pause, the health factor
    /// falls under the trigger, and the guard sells at the pool's price, far above the oracle. No upper rejection.
    function test_multiplierChangeWithoutAPause_sellsAtThePoolPrice() public {
        _openLoan(NVDAC, 100e8, 1.4e18);
        _setup(NVDAC, 100e8);
        _poolAtTheOracle(NVDAC);
        uint256 poolPrice = _spot(NVDAC);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        vm.mockCall(
            address(oracle),
            abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)),
            abi.encode(oracle.getReservePrice(NVDAC) * 75 / 100)
        );
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        assertLt(hfBefore, 1.15e18, "the wrong oracle puts the loan under the trigger");

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertGt(plan.twapPrice * 100, plan.oraclePrice * 130, "the TWAP is a third above the oracle");
        assertEq(plan.floorPrice, _floorAt(plan, CEILING_PPM), "the floor follows the pool, not the oracle");
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();
        uint256 salePrice = usdcReceived * 1e8 * 1e18 / (stockSold * 1e6);
        assertGe(salePrice, plan.floorPrice, "at or above the floor");
        assertGt(salePrice * 100, poolPrice * 97, "within 3% of the pool price");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "health factor rises");
    }

    // ---------------------------------------------------------------- R9, R46: Sunday reopen

    /// Friday close: the feed stops. After 25 h protect stops too. Sunday reopen: the first fresh price is 18% lower
    /// and the pool gaps with it, taking the loan under 1. Each step refuses for a named reason: in the reopen block
    /// the TWAP still holds the floor above the pool (Oversell; the fee keeps its value until the next block); then
    /// the jump lifts the pool's fee over the ceiling (FeeAtCeiling) until its 120 s mean catches up; then protect
    /// sells and restores the loan.
    function test_sundayReopen_guardFirst_waitsForTheTwap_thenRestoresTheLoan() public {
        EtchedFeed feed = _fridayClose(1.18e18);
        vm.warp(block.timestamp + 25 hours + 1);
        vm.expectPartialRevert(CollateralChecks.FeedTooOld.selector);
        guard.previewProtect(borrower, false, type(uint256).max);

        vm.warp(block.timestamp + 24 hours);
        _reopen(feed, 8_200);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1e18, "the gap takes the loan under 1");
        assertLt(IFeeRead(guard.pool(NVDAC)).fee(), 25_000, "reopen block: the fee is still under the ceiling");
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        uint256[3] memory waits = [uint256(30), 31, 29];
        for (uint256 i; i < waits.length; i++) {
            _after(waits[i]);
            uint256 fee = IFeeRead(guard.pool(NVDAC)).fee();
            assertGe(fee, 25_000, "the jump holds the fee at or over the ceiling");
            vm.expectRevert(abi.encodeWithSelector(TutelaGuard.FeeAtCeiling.selector, NVDAC, fee));
            vm.prank(keeper);
            guard.protect(borrower, false, type(uint256).max);
        }

        _after(31);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertGt(hfAfter, 1.2e18, "restored to about the target");
        assertGt(hfAfter, hfBefore, "health factor rose");
    }

    /// The TWAP wait alone. A 3.5% reopen gap keeps the pool's fee under the ceiling the whole time (no
    /// FeeAtCeiling), so what holds protect back is the 60 s TWAP: in the reopen block the floor is over the pool
    /// itself; 30 s later the TWAP is still about halfway and the sale refuses with Oversell; once the window has
    /// passed, protect sells. With a 2 s window the TWAP would have caught up by the 30 s step and protect would
    /// sell there.
    function test_sundayReopen_smallGap_waitsOnlyForTheTwapWindow() public {
        EtchedFeed feed = _fridayClose(1.17e18);
        vm.warp(block.timestamp + 49 hours);
        _reopen(feed, 9_650);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.15e18, "under the trigger after the gap");
        assertGt(
            guard.previewProtect(borrower, false, type(uint256).max).floorPrice, _spot(NVDAC), "reopen block: the floor is over the pool"
        );

        uint256[2] memory waits = [uint256(0), 30];
        for (uint256 i; i < waits.length; i++) {
            if (waits[i] != 0) _after(waits[i]);
            assertGt(guard.effectiveBand(NVDAC), 0, "the fee leaves room under the ceiling");
            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
            // The TWAP still lags the gap by more than 1.5%.
            assertGt(plan.twapPrice * 1000, _spot(NVDAC) * 1015, "the TWAP lags the pool");
            vm.expectPartialRevert(TutelaGuard.Oversell.selector);
            vm.prank(keeper);
            guard.protect(borrower, false, type(uint256).max);
        }

        _after(31);
        assertGt(guard.effectiveBand(NVDAC), 0, "the fee still leaves room");
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "sells once the window has passed");
    }

    /// Same reopen, but a liquidator acts first in the reopen block. The liquidation lifts the loan above the
    /// trigger, so the guard's protect after it refuses with HealthAboveTrigger and changes nothing.
    function test_sundayReopen_liquidatorFirst_guardFailsCleanly() public {
        EtchedFeed feed = _fridayClose(1.18e18);
        vm.warp(block.timestamp + 49 hours);
        _reopen(feed, 8_200);
        address liquidator = makeAddr("liquidator");
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(liquidator, 1_000_000e6), "liquidator funded");
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        vm.startPrank(liquidator);
        IERC20(USDC).approve(SPOKE, type(uint256).max);
        ISpokeLiquidation(SPOKE).liquidationCall(NVDAC, USDC_RESERVE, borrower, type(uint256).max, false);
        vm.stopPrank();
        assertLt(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "the liquidator took stock");

        assertGt(
            LOAN.getUserAccountData(borrower).healthFactor, 1.15e18, "the liquidation left the loan above the trigger"
        );

        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 left = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        vm.expectPartialRevert(TutelaGuard.HealthAboveTrigger.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), left, "stock unchanged");
    }

    /// A loan the guard protected before the close (to the 1.25 target) stays above 1 through the same 18% gap, so
    /// no liquidator can act; the guard sells again once the TWAP catches up.
    function test_sundayReopen_loanProtectedBeforeTheClose_staysAboveOne() public {
        EtchedFeed feed = _fridayClose(1.2e18);
        _priceFallsTo(NVDAC, 1.1e18);
        _feedAt(feed, ISpokeOracle(LOAN.ORACLE()).getReservePrice(NVDAC));
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.249e18, "protected to the target on Friday");

        vm.warp(block.timestamp + 49 hours);
        _reopen(feed, 8_200);
        uint256 hfAtReopen = LOAN.getUserAccountData(borrower).healthFactor;
        assertGt(hfAtReopen, 1e18, "above 1 after the gap");
        assertLt(hfAtReopen, 1.15e18, "under the trigger");

        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfAtReopen, "sold again after the TWAP caught up");
    }

    // ---------------------------------------------------------------- R15: slice caps clear their pools

    /// The deploy's slice caps (FORK_FACTS.md) on all 8 stocks: a protect of exactly the cap sells on the pool at or
    /// above the floor, at the pinned block's fee.
    function test_sliceCap_clearsItsPoolWithinTheBand_onAllEightStocks() public {
        uint256[8] memory stocks = [uint256(0), 1, 2, 3, 4, 5, 6, 8];
        uint256[8] memory caps =
            [uint256(243_079e6), 215_385e6, 223_194e6, 113_726e6, 160_765e6, 217_916e6, 193_139e6, 195_144e6];
        uint256[9] memory deployCaps;
        for (uint256 i; i < 8; i++) {
            deployCaps[stocks[i]] = caps[i];
        }
        guard = _deployGuard(deployCaps);
        for (uint256 i; i < 8; i++) {
            uint256 snapshot = vm.snapshotState();
            uint256 stock = stocks[i];
            uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
            _openLoan(stock, 1_600_000e8 * 1e8 / price, 1.5e18);
            _setup(stock, type(uint256).max);
            vm.prank(borrower);
            guard.setRule(1.35e18, 1.6e18);
            _priceFallsTo(stock, 1.02e18);

            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
            assertEq(plan.repay, caps[i], "the slice cap sets the repay");
            assertEq(plan.floorPrice, _floorAt(plan, CEILING_PPM), "band at the ceiling at the pinned fee");
            vm.recordLogs();
            vm.prank(keeper);
            guard.protect(borrower, false, type(uint256).max);
            (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();
            assertGe(usdcReceived * 1e8 * 1e18 / (stockSold * 1e6), plan.floorPrice, "sold at or above the floor");
            vm.revertToState(snapshot);
            vm.clearMockedCalls();
        }
    }

    // ---------------------------------------------------------------- R48: TWAP window and a steady fall

    /// The worst measured steady fall (GOOGLc, 8.09% in 300 s), replayed on NVDAc in 5 s steps with the oracle and
    /// the pool falling together. At the 60 s window the TWAP lags the pool by about the 0.809% steady-fall term of
    /// baseBand, inside its lag terms, and protect sells at the end of the fall.
    uint256 constant STEPS = 60;

    function test_steadyFallAtTheWorstMeasuredSpeed_twapLagStaysInsideTheBand_andProtectSells() public {
        _openLoan(NVDAC, 100e8, 1.2e18);
        _setup(NVDAC, 100e8);
        _poolAtTheOracle(NVDAC);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 start = oracle.getReservePrice(NVDAC);
        uint256 poolStart = _spot(NVDAC);
        for (uint256 step = 1; step <= STEPS; step++) {
            uint256 left = 1e6 - 80_900 * step / STEPS;
            vm.warp(block.timestamp + 300 / STEPS);
            vm.roll(block.number + 150 / STEPS);
            vm.mockCall(
                address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)), abi.encode(start * left / 1e6)
            );
            mover.moveTo(_pool(NVDAC), _sqrtPriceFor(poolStart * left / 1e6));
        }
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.15e18, "under the trigger after the fall");

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        uint256 spot = _spot(NVDAC);
        uint256 lagPpm = (plan.twapPrice - spot) * PPM / spot;
        // baseBand holds 0.5% for oracle lag and 0.809% for the TWAP lag of a smooth fall at this speed. In steps
        // the pool ends up to a step under the smooth fall, so the measured lag sits a little above 0.809%; it
        // stays inside the two lag terms together.
        assertGt(lagPpm, 8_090 / 2, "the TWAP lags the falling pool");
        assertLt(lagPpm, 8_090 + 5_000, "TWAP lag inside the lag terms of baseBand (0.809% + 0.5%)");
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.2e18, "sold during the fall");
    }
}
