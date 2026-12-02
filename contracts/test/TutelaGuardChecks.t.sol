// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {CollateralChecks, IAaveOracleSources, IFeed} from "../src/CollateralChecks.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";
import {GuardFork} from "./GuardFork.sol";

interface ISpokeReserveConfigWrite {
    function updateReserveConfig(uint256 reserveId, IAaveSpoke.ReserveConfig calldata config) external;
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Protect and previewProtect refuse a loan under its trigger when a collateral reserve is paused or a collateral
/// stock's feed is older than 25 hours, before anything is sized or moved. Feeds are etched (same price, chosen
/// update time); pauses are real spoke config changes through a governance stand-in.
contract TutelaGuardChecksForkTest is GuardFork {
    uint256 constant TSLAC = 6;

    function test_guardedStockFeedOlderThan25Hours_protectAndPreviewRefuse() public {
        _guardedLoanUnderTrigger();
        uint256 updatedAt = block.timestamp - 25 hours - 1;
        _etchFeed(NVDAC, updatedAt);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, NVDAC, updatedAt));
    }

    function test_guardedReservePaused_protectAndPreviewRefuse() public {
        _guardedLoanUnderTrigger();
        _pause(NVDAC);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, NVDAC));
    }

    function test_multiStockLoan_otherCollateralStockFeedTooOld_protectAndPreviewRefuse() public {
        _supply(TSLAC, 10e8);
        _guardedLoanUnderTrigger();
        uint256 updatedAt = block.timestamp - 26 hours;
        _etchFeed(TSLAC, updatedAt);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, TSLAC, updatedAt));
    }

    function test_multiStockLoan_otherCollateralReservePaused_protectAndPreviewRefuse() public {
        _supply(TSLAC, 10e8);
        _guardedLoanUnderTrigger();
        _pause(TSLAC);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, TSLAC));
    }

    /// The checks come after the rule check: a borrower with no rule gets RuleOff, even with a paused reserve.
    function test_noRule_pausedReserve_refusesWithRuleOff() public {
        _supply(NVDAC, 100e8);
        _borrowTo(1.5e18);
        _pause(NVDAC);
        vm.expectRevert(abi.encodeWithSignature("RuleOff()"));
        guard.previewProtect(borrower, false, type(uint256).max);
    }

    // ---------------------------------------------------------------- helpers

    function _expectRefusal(bytes memory reason) internal {
        vm.expectRevert(reason);
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.expectRevert(reason);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
    }

    /// NVDAc loan at 1.5 with the guard on (trigger 1.15), then the NVDAc price falls to health factor 1.1.
    function _guardedLoanUnderTrigger() internal {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.15e18, "under the trigger");
    }

    /// Replaces the reserve's Aave feed with one that reports the same price, last updated at `updatedAt`.
    function _etchFeed(uint256 reserveId, uint256 updatedAt) internal {
        address feed = IAaveOracleSources(LOAN.ORACLE()).getReserveSource(reserveId);
        (uint80 roundId, int256 answer,,,) = IFeed(feed).latestRoundData();
        vm.etch(feed, address(new EtchedFeed()).code);
        EtchedFeed(feed).set(roundId, answer, updatedAt);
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
        ISpokeReserveConfigWrite(SPOKE).updateReserveConfig(reserveId, config);
    }
}
