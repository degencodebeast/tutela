// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {CollateralChecks} from "../src/CollateralChecks.sol";
import {ISpokeLoan, ISpokeOracle} from "../src/AaveV4Money.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";
import {ForkPort} from "./fork/ForkPort.sol";

/// Calls the checks the way the guard will: one external call, so a test can expect its revert.
contract CollateralChecksCaller {
    function check(ISpokeLoan spoke, address borrower, uint256 guardedStock) external view {
        CollateralChecks.check(spoke, borrower, guardedStock);
    }
}

interface IAaveOracleSources {
    function getReserveSource(uint256 reserveId) external view returns (address);
}

interface IFeedRound {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json
/// (Wednesday 2026-11-25 18:46 ET). The freshness and pause checks that protect will run before it sizes
/// anything (a later change adds the call from protect): every collateral reserve of the loan unpaused, every
/// collateral stock's feed updated within 25 hours.
/// Feeds are etched (EtchedFeed): same price, chosen update time. Pauses are real spoke config changes made
/// through a governance stand-in (the access manager is mocked to allow the call).
contract CollateralChecksForkTest is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    uint256 constant AAPLC = 0;
    uint256 constant NVDAC = 5;
    uint256 constant TSLAC = 6;
    uint256 constant USDC_RESERVE = 7;

    /// Friday 2026-11-27 19:55 ET: the last feed update before the 24/5 feeds stop at the Friday 20:00 ET close.
    uint256 constant FRIDAY_LAST_UPDATE = 1_795_827_300;
    /// Saturday 2026-11-28 20:00 ET: 24 h 05 min after the last update.
    uint256 constant SATURDAY_20_00_ET = 1_795_914_000;
    /// Saturday 2026-11-28 21:00 ET: 25 h 05 min after the last update.
    uint256 constant SATURDAY_21_00_ET = 1_795_917_600;

    ISpokeLoan constant LOAN = ISpokeLoan(SPOKE);
    CollateralChecksCaller checks;
    address borrower = makeAddr("borrower");

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        checks = new CollateralChecksCaller();
    }

    // ---------------------------------------------------------------- fresh and unpaused

    function test_realFeedsAtThePinnedBlock_nothingPaused_passes() public {
        _openLoan(NVDAC, 10e8);
        _supply(AAPLC, 10e8);
        checks.check(LOAN, borrower, NVDAC);
    }

    // ---------------------------------------------------------------- freshness (R6, R42, R50)

    function test_guardedStockFeedOlderThan25Hours_refuses() public {
        _openLoan(NVDAC, 10e8);
        uint256 updatedAt = block.timestamp - 25 hours - 1;
        _etchFeed(NVDAC, updatedAt);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, NVDAC, updatedAt));
        checks.check(LOAN, borrower, NVDAC);
    }

    function test_guardedStockFeedExactly25HoursOld_passes() public {
        _openLoan(NVDAC, 10e8);
        _etchFeed(NVDAC, block.timestamp - 25 hours);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// R50: the feeds stop at the Friday close. On Saturday at 20:00 ET every feed is 24 h 05 min old and the check
    /// passes; at 21:00 ET every feed is 25 h 05 min old and the check refuses until the reopen.
    function test_weekend_everyCollateralFeedFrozenSinceFriday_passesSaturday2000Et_refusesSaturday2100Et() public {
        _openLoan(NVDAC, 10e8);
        _supply(AAPLC, 10e8);
        _supply(TSLAC, 10e8);
        _etchFeed(AAPLC, FRIDAY_LAST_UPDATE);
        _etchFeed(NVDAC, FRIDAY_LAST_UPDATE);
        _etchFeed(TSLAC, FRIDAY_LAST_UPDATE);

        vm.warp(SATURDAY_20_00_ET);
        checks.check(LOAN, borrower, NVDAC);

        vm.warp(SATURDAY_21_00_ET);
        // The first collateral reserve by id names the refusal; every one of them is too old.
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, AAPLC, FRIDAY_LAST_UPDATE));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// R42: the guarded stock is fresh, but another collateral stock's feed is too old.
    function test_multiStockLoan_otherCollateralStockFeedTooOld_refuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 10e8);
        uint256 updatedAt = block.timestamp - 26 hours;
        _etchFeed(TSLAC, updatedAt);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, TSLAC, updatedAt));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// A stock the loan does not hold as collateral does not stop protect, however old its feed.
    function test_feedTooOld_onAStockOutsideTheLoan_passes() public {
        _openLoan(NVDAC, 10e8);
        _etchFeed(TSLAC, block.timestamp - 30 days);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// Supplied but not marked as collateral: it does not count toward the health factor, so it does not stop
    /// protect.
    function test_feedTooOld_onSuppliedStockNotUsedAsCollateral_passes() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 10e8);
        vm.prank(borrower);
        ISpoke(SPOKE).setUsingAsCollateral(TSLAC, false, borrower);
        _etchFeed(TSLAC, block.timestamp - 30 days);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// The collateral flag stays on after a full withdraw, and the borrower cannot turn it off while the reserve
    /// is paused. A stock the borrower no longer holds is outside the loan and does not stop protect.
    function test_reservePaused_onACollateralStockWithdrawnInFull_passes() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 1e8);
        vm.prank(borrower);
        ISpokeWithdraw(SPOKE).withdraw(TSLAC, type(uint256).max, borrower);
        (bool collateral,) = LOAN.getUserReserveStatus(TSLAC, borrower);
        assertTrue(collateral, "flag still on after a full withdraw");
        assertEq(LOAN.getUserSuppliedAssets(TSLAC, borrower), 0, "nothing supplied");
        _pause(TSLAC);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// Empty means exactly 0. The smallest supply, 1 unit, in a paused stock still counts.
    function test_reservePaused_onACollateralStockWithOneUnitSupplied_refuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 1);
        assertGt(LOAN.getUserPosition(TSLAC, borrower).suppliedShares, 0, "one unit gives shares");
        _pause(TSLAC);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, TSLAC));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// Empty means exactly 0. The smallest supply, 1 unit, of a stock whose feed is too old still counts. On the
    /// fork, 1 unit gives 1 share that reads as 1 unit of assets.
    function test_feedTooOld_onACollateralStockWithOneUnitSupplied_refuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 1);
        assertEq(LOAN.getUserPosition(TSLAC, borrower).suppliedShares, 1, "one unit gives one share");
        assertEq(LOAN.getUserSuppliedAssets(TSLAC, borrower), 1, "one share reads as one unit");
        uint256 updatedAt = block.timestamp - 26 hours;
        _etchFeed(TSLAC, updatedAt);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, TSLAC, updatedAt));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// Shares above 0 that read as 0 assets after rounding still count. The asset read is mocked to 0: at a
    /// supply index of 1 or more one share is never worth 0 units, so the fork cannot reach this state alone.
    function test_reservePaused_onSharesThatReadAsZeroAssets_refuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(TSLAC, 1);
        vm.mockCall(SPOKE, abi.encodeCall(ISpokeLoan.getUserSuppliedAssets, (TSLAC, borrower)), abi.encode(0));
        assertEq(LOAN.getUserSuppliedAssets(TSLAC, borrower), 0, "assets read as 0");
        _pause(TSLAC);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, TSLAC));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// The collateral flag on a reserve the borrower never supplied: outside the loan.
    function test_feedTooOld_onACollateralFlagWithNoSupply_passes() public {
        _openLoan(NVDAC, 10e8);
        vm.prank(borrower);
        ISpoke(SPOKE).setUsingAsCollateral(TSLAC, true, borrower);
        (bool collateral,) = LOAN.getUserReserveStatus(TSLAC, borrower);
        assertTrue(collateral, "flag on with no supply");
        _etchFeed(TSLAC, block.timestamp - 30 days);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// A guarded stock id the spoke does not have refuses, rather than skipping the guarded stock's checks.
    function test_guardedStockNotAReserveOnTheSpoke_refuses() public {
        _openLoan(NVDAC, 10e8);
        uint256 count = LOAN.getReserveCount();
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.UnknownReserve.selector, count));
        checks.check(LOAN, borrower, count);
    }

    // ---------------------------------------------------------------- pause (R7, R42)

    function test_guardedReservePaused_refuses() public {
        _openLoan(NVDAC, 10e8);
        _pause(NVDAC);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, NVDAC));
        checks.check(LOAN, borrower, NVDAC);
    }

    /// R42: the guarded stock is fine, but another collateral stock's reserve is paused.
    function test_multiStockLoan_otherCollateralReservePaused_refuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(AAPLC, 10e8);
        _pause(AAPLC);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, AAPLC));
        checks.check(LOAN, borrower, NVDAC);
    }

    function test_reservePaused_onAStockOutsideTheLoan_passes() public {
        _openLoan(NVDAC, 10e8);
        _pause(TSLAC);
        checks.check(LOAN, borrower, NVDAC);
    }

    /// The guarded stock stays checked when the borrower turns its collateral use off.
    function test_guardedStockNotUsedAsCollateral_paused_stillRefuses() public {
        _openLoan(NVDAC, 10e8);
        _supply(AAPLC, 100e8);
        vm.prank(borrower);
        ISpoke(SPOKE).setUsingAsCollateral(NVDAC, false, borrower);
        _pause(NVDAC);
        vm.expectRevert(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, NVDAC));
        checks.check(LOAN, borrower, NVDAC);
    }

    // ---------------------------------------------------------------- helpers

    function _standIn(uint256 reserveId) internal returns (StandInStockToken token) {
        ISpokeLoan.Reserve memory reserve = LOAN.getReserve(reserveId);
        token = StandInStockToken(reserve.underlying);
        if (reserve.underlying.code.length > 1) return token;
        vm.etch(reserve.underlying, address(new StandInStockToken()).code);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        token.mint(reserve.hub, 1e18);
    }

    function _supply(uint256 reserveId, uint256 amount) internal {
        StandInStockToken token = _standIn(reserveId);
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(SPOKE, amount);
        ISpoke(SPOKE).supply(reserveId, amount, borrower);
        ISpoke(SPOKE).setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }

    /// A loan on one stock at health factor about 1.3.
    function _openLoan(uint256 stock, uint256 amount) internal {
        _supply(stock, amount);
        vm.startPrank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, 1e6, borrower);
        uint256 k = LOAN.getUserAccountData(borrower).healthFactor * 1e6;
        ISpoke(SPOKE).borrow(USDC_RESERVE, k / 1.3e18 - 1e6, borrower);
        vm.stopPrank();
    }

    /// Replaces the reserve's Aave feed with one that reports the same price, last updated at `updatedAt`.
    /// The spoke's price and the loan's health factor do not change.
    function _etchFeed(uint256 reserveId, uint256 updatedAt) internal {
        address feed = IAaveOracleSources(LOAN.ORACLE()).getReserveSource(reserveId);
        (uint80 roundId, int256 answer,,,) = IFeedRound(feed).latestRoundData();
        uint256 priceBefore = ISpokeOracle(LOAN.ORACLE()).getReservePrice(reserveId);
        uint256 healthBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.etch(feed, address(new EtchedFeed()).code);
        EtchedFeed(feed).set(roundId, answer, updatedAt);
        assertEq(ISpokeOracle(LOAN.ORACLE()).getReservePrice(reserveId), priceBefore, "etched feed keeps the price");
        assertEq(LOAN.getUserAccountData(borrower).healthFactor, healthBefore, "etched feed keeps the health factor");
    }

    /// Pauses the reserve on the spoke, as Aave governance would for a corporate action.
    function _pause(uint256 reserveId) internal {
        vm.mockCall(
            IAaveSpoke(SPOKE).authority(),
            abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector),
            abi.encode(true, 0)
        );
        IAaveSpoke.ReserveConfig memory config = IAaveSpoke(SPOKE).getReserveConfig(reserveId);
        config.paused = true;
        ISpokeReserveConfig(SPOKE).updateReserveConfig(reserveId, config);
        assertTrue(IAaveSpoke(SPOKE).getReserveConfig(reserveId).paused, "reserve paused on the spoke");
    }
}

interface ISpokeWithdraw {
    function withdraw(uint256 reserveId, uint256 amount, address onBehalfOf) external returns (uint256, uint256);
}

interface ISpokeReserveConfig {
    function updateReserveConfig(uint256 reserveId, IAaveSpoke.ReserveConfig calldata config) external;
}
