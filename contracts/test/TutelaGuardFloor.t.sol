// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ICLPool} from "../src/AerodromeCL.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {CollateralChecks, IAaveOracleSources, IFeed} from "../src/CollateralChecks.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {GuardFork} from "./GuardFork.sol";
import {IPoolPrice, PoolMover} from "./PoolMover.sol";

/// Aave V4 spoke liquidation (aave/aave-v4 ISpoke).
interface ISpokeLiquidation {
    function liquidationCall(
        uint256 collateralReserveId,
        uint256 debtReserveId,
        address user,
        uint256 debtToCover,
        bool receiveShares
    ) external;
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The real floor: max(oracle, TWAP) x (1 - effective band), effective band = min(base band + the pool's charged
/// fee, band ceiling), with the real sale on each stock's pool. Pools are moved by trades in the test (stand-in
/// stock, USDC from Morpho Blue's balance); oracle prices by mocks or etched feeds.
contract TutelaGuardFloorForkTest is GuardFork {
    uint256 constant PPM = 1_000_000;
    uint256 constant CEILING_PPM = 25_000;
    bytes32 constant RECEIPT_TOPIC = keccak256(
        "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)"
    );

    PoolMover mover;

    function setUp() public override {
        super.setUp();
        mover = new PoolMover();
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(address(mover), 3_000_000e6), "mover funded");
    }

    // ---------------------------------------------------------------- R5, R45: no spot, no push

    /// A trader pushes the pool down in the same transaction, below the floor: the TWAP does not move, so the floor
    /// does not move, and the pool cannot pay the need for the stock the floor allows.
    function test_inTransactionPushDown_doesNotMoveTheFloor_andTheSaleReverts() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        TutelaGuard.Plan memory before = guard.previewProtect(borrower, false);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(before.floorPrice * 99 / 100));
        TutelaGuard.Plan memory pushed = guard.previewProtect(borrower, false);
        assertEq(pushed.twapPrice, before.twapPrice, "the TWAP ignores the push");
        assertEq(pushed.floorPrice, before.floorPrice, "the floor ignores the push");

        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "nothing changed");
    }

    /// A pushed-up spot changes neither the floor nor the slice; the sale only needs less stock.
    function test_inTransactionPushUp_leavesTheFloorAndSlice_andSellsLessStock() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        TutelaGuard.Plan memory before = guard.previewProtect(borrower, false);
        uint256 soldUnpushed = _stockSoldByProtect();

        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 105 / 100));
        TutelaGuard.Plan memory pushed = guard.previewProtect(borrower, false);
        assertEq(pushed.floorPrice, before.floorPrice, "floor unchanged");
        assertEq(pushed.twapPrice, before.twapPrice, "TWAP unchanged");
        assertEq(pushed.slice, before.slice, "slice unchanged");
        uint256 soldPushed = _stockSoldByProtect();
        assertLt(soldPushed, soldUnpushed, "the higher pool price sells less stock");
    }

    // ---------------------------------------------------------------- R45, R58: the effective band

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
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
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
        guard.protect(borrower, false);
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();

        uint256 salePrice = usdcReceived * 1e8 * 1e18 / (stockSold * 1e6);
        assertGe(salePrice, plan.floorPrice, "sold at or above the floor");
        uint256 lagPpm = (risen - plan.twapPrice) * PPM / risen;
        uint256 lossPpm = (risen - salePrice) * PPM / risen;
        assertLe(lossPpm, lagPpm + CEILING_PPM, "loss <= TWAP lag + band ceiling");
        assertGt(lossPpm, lagPpm, "the push took more than the lag alone");
    }

    // ---------------------------------------------------------------- R33: wrong oracle without a pause

    // ---------------------------------------------------------------- R9, R46: Sunday reopen

    /// Friday close: the feed stops. After 25 h protect stops too. Sunday reopen: the first fresh price is 18% lower
    /// and the pool gaps with it, taking the loan under 1. Protect waits while the TWAP holds the floor above the
    /// pool, then sells and restores the loan.
    function test_sundayReopen_guardFirst_waitsForTheTwap_thenRestoresTheLoan() public {
        EtchedFeed feed = _fridayClose(1.18e18);
        vm.warp(block.timestamp + 25 hours + 1);
        vm.expectPartialRevert(CollateralChecks.FeedTooOld.selector);
        guard.previewProtect(borrower, false);

        vm.warp(block.timestamp + 24 hours);
        _reopen(feed, 8_200);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1e18, "the gap takes the loan under 1");
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);

        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        guard.protect(borrower, false);
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertGt(hfAfter, 1.2e18, "restored to about the target");
        assertGt(hfAfter, hfBefore, "health factor rose");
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
        guard.protect(borrower, false);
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
        guard.protect(borrower, false);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.249e18, "protected to the target on Friday");

        vm.warp(block.timestamp + 49 hours);
        _reopen(feed, 8_200);
        uint256 hfAtReopen = LOAN.getUserAccountData(borrower).healthFactor;
        assertGt(hfAtReopen, 1e18, "above 1 after the gap");
        assertLt(hfAtReopen, 1.15e18, "under the trigger");

        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
        vm.prank(keeper);
        guard.protect(borrower, false);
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

            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
            assertEq(plan.repay, caps[i], "the slice cap sets the repay");
            assertEq(plan.floorPrice, _floorAt(plan, CEILING_PPM), "band at the ceiling at the pinned fee");
            vm.recordLogs();
            vm.prank(keeper);
            guard.protect(borrower, false);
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

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        uint256 spot = _spot(NVDAC);
        uint256 lagPpm = (plan.twapPrice - spot) * PPM / spot;
        // baseBand holds 0.5% for oracle lag and 0.809% for the TWAP lag of a smooth fall at this speed. In steps
        // the pool ends up to a step under the smooth fall, so the measured lag sits a little above 0.809%; it
        // stays inside the two lag terms together.
        assertGt(lagPpm, 8_090 / 2, "the TWAP lags the falling pool");
        assertLt(lagPpm, 8_090 + 5_000, "TWAP lag inside the lag terms of baseBand (0.809% + 0.5%)");
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, 1.2e18, "sold during the fall");
    }

    // ---------------------------------------------------------------- helpers

    /// Floor = reference x (1 - band), rounded up; reference = max(oracle, TWAP) from the plan.
    function _floorAt(TutelaGuard.Plan memory plan, uint256 bandPpm) internal pure returns (uint256) {
        return Math.mulDiv(Math.max(plan.oraclePrice, plan.twapPrice), PPM - bandPpm, PPM, Math.Rounding.Ceil);
    }

    function _pool(uint256 stock) internal view returns (ICLPool) {
        return ICLPool(guard.pool(stock));
    }

    /// USDC per whole stock (18 decimals) to the pool's sqrt price: stock units per USDC unit = 1e20 / price.
    function _sqrtPriceFor(uint256 usdcPerStock) internal pure returns (uint160) {
        return uint160(Math.sqrt(Math.mulDiv(1e20, 1 << 192, usdcPerStock)));
    }

    /// The pool's spot price, USDC per whole stock with 18 decimals.
    function _spot(uint256 stock) internal view returns (uint256) {
        (uint160 sqrtPrice,,,,,) = IPoolPrice(guard.pool(stock)).slot0();
        return Math.mulDiv(Math.mulDiv(1e20, 1 << 96, sqrtPrice), 1 << 96, sqrtPrice);
    }

    /// Moves the stock's pool to its oracle price, then lets 150 s pass, so the 60 s TWAP and the fee module's
    /// 120 s mean tick both sit at the new price. Stand-in stock must already be in place.
    function _poolAtTheOracle(uint256 stock) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 usdcPerStock = oracle.getReservePrice(stock) * 1e18 / oracle.getReservePrice(USDC_RESERVE);
        mover.moveTo(_pool(stock), _sqrtPriceFor(usdcPerStock));
        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
    }

    /// A loan of `stock` alone, guarded, under the trigger by its oracle price.
    function _guardedLoanUnderTrigger(uint256 stock) internal {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
        _openLoan(stock, 20_000e8 * 1e8 / price, 1.5e18);
        _setup(stock, type(uint256).max);
        _priceFallsTo(stock, 1.1e18);
    }

    /// As in the sale tests: NVDAc guarded beside a falling AAPLc, the slice cap at `cap`.
    function _guardedNvdacBesideFallingAaplc(uint256 cap) internal {
        guard = _deployGuard(_caps(cap));
        _supply(AAPLC, 1_000e8);
        _supply(NVDAC, 200e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.05e18);
    }

    function _stockSoldByProtect() internal returns (uint256 sold) {
        uint256 snapshot = vm.snapshotState();
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false);
        (, sold) = _saleOfReceipt();
        vm.revertToState(snapshot);
    }

    function _sellsAfterPushTo(uint256 usdcPerStock) internal returns (bool ok) {
        uint256 snapshot = vm.snapshotState();
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(usdcPerStock));
        vm.prank(keeper);
        try guard.protect(borrower, false) {
            ok = true;
        } catch {}
        vm.revertToState(snapshot);
    }

    function _saleOfReceipt() internal returns (uint256 usdcReceived, uint256 stockSold) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            (stockSold, usdcReceived) = (f[2], f[4]);
        }
        assertEq(found, 1, "one receipt");
    }

    // ---------------------------------------------------------------- weekend

    /// Friday close: an NVDAc loan at `hf`, guarded, its pool at its oracle price, and its feed etched so it keeps
    /// the Friday price and update time from now on.
    function _fridayClose(uint256 hf) internal returns (EtchedFeed feed) {
        _openLoan(NVDAC, 100e8, hf);
        _setup(NVDAC, 100e8);
        _poolAtTheOracle(NVDAC);
        feed = EtchedFeed(IAaveOracleSources(LOAN.ORACLE()).getReserveSource(NVDAC));
        (uint80 roundId, int256 answer,,,) = IFeed(address(feed)).latestRoundData();
        vm.etch(address(feed), address(new EtchedFeed()).code);
        feed.set(roundId, answer, block.timestamp);
    }

    /// The feed reports `price` (oracle units) now, and the oracle mock (if any) is cleared so Aave reads it.
    function _feedAt(EtchedFeed feed, uint256 price) internal {
        vm.clearMockedCalls();
        (uint80 roundId,,,,) = feed.latestRoundData();
        feed.set(roundId + 1, int256(price), block.timestamp);
    }

    /// Sunday reopen: the first fresh price is the Friday price x `bps` / 10,000, and the pool gaps by the same.
    function _reopen(EtchedFeed feed, uint256 bps) internal {
        (uint80 roundId, int256 answer,,,) = feed.latestRoundData();
        feed.set(roundId + 1, answer * int256(bps) / 10_000, block.timestamp);
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * bps / 10_000));
    }
}
