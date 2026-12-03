// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {FloorFork} from "./FloorFork.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json, with the real
/// guard and the real pools (stock stand-in). The attempt to set the volume budget's window (R2, Q62, Q69a) from the
/// recovery after one slice at the deploy cap, and what it showed.
///
/// A fork has no arbitrage: no trader brings the pool back after the sale. So this can measure only the guard's own
/// recovery (the 60 s TWAP and the pool fee's 120 s mean tick), not the market's. Each test puts the pool at the
/// oracle price, borrows a $1.6M loan to health factor 1.02 (rule 1.35 / 1.60), sells one slice at the cap through a
/// first guard, moves the Aave oracle to the pool's new price (the market fell with the sale), and then tries a second
/// slice at the cap through a second guard on the same loan, whose own budget is unused. After 120 s the TWAP and the
/// fee have settled, yet the second slice is still refused at 120 s and at 600 s: on six pools the first slice took
/// so much of the pool's USDC that no price pays a second cap, on NVDAc the second slice needs 0.36% more stock than
/// the floor allows, and on MSFTc the first slice itself is refused at the oracle price. The window stays at its
/// start value, 2 minutes; the keeper sizes each slice by simulation.
contract TutelaGuardWindowForkTest is FloorFork {
    uint256 constant SETTLED = 120;
    uint256 constant LONG_WAIT = 600;

    TutelaGuard first;
    TutelaGuard second;

    function test_window_startValueIsTwoMinutes() public view {
        assertEq(guard.BUDGET_WINDOW(), 2 minutes, "start value, kept (the fork cannot measure the market's recovery)");
    }

    function test_window_aaplc_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(0, 243_079e6);
    }

    function test_window_amznc_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(1, 215_385e6);
    }

    function test_window_googlc_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(2, 223_194e6);
    }

    function test_window_metac_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(3, 113_726e6);
    }

    function test_window_tslac_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(6, 193_139e6);
    }

    function test_window_spcxc_firstSliceTakesThePoolsUsdc_secondNeverFills() public {
        _drained(8, 195_144e6);
    }

    /// NVDAc's pool keeps the USDC, but the deeper liquidity is thinner: the second slice needs about 0.36% more stock
    /// than the floor's maximum, after 120 s and after 600 s alike.
    function test_window_nvdac_secondSliceNeedsAboutAThirdOfAPercentOverTheFloor() public {
        uint256 cap = 217_916e6;
        _firstSliceThenOracleFollows(5, cap);
        assertGt(IERC20(USDC).balanceOf(address(_pool(5))), cap, "USDC for a second cap is there");
        _settle(5, SETTLED);
        _assertNvdacOversellRatio(cap);
        vm.warp(block.timestamp + LONG_WAIT - SETTLED);
        vm.roll(block.number + (LONG_WAIT - SETTLED) / 2);
        _assertNvdacOversellRatio(cap);
    }

    /// MSFTc's pool holds about one cap of USDC (FORK_FACTS.md): moved to the oracle price, even the first slice at
    /// the cap is refused.
    function test_window_msftc_firstCapSliceRefusedAtTheOraclePrice() public {
        uint256 cap = 160_765e6;
        _loanWithTwoGuards(4, cap);
        (uint256 stockIn, uint256 maxStockIn) = _oversell(first, cap);
        assertGt(stockIn, maxStockIn, "Oversell on the first slice");
    }

    // ---------------------------------------------------------------- helpers

    /// The first slice leaves less USDC in the pool than one cap; once the TWAP and the fee have settled (120 s), and
    /// still at 600 s, the second slice at the cap is refused with Oversell, the pool asking far more stock than exists.
    function _drained(uint256 stock, uint256 cap) internal {
        _firstSliceThenOracleFollows(stock, cap);
        assertLt(IERC20(USDC).balanceOf(address(_pool(stock))), cap, "the pool holds less USDC than one cap");
        _settle(stock, SETTLED);
        (uint256 stockIn, uint256 maxStockIn) = _oversell(second, cap);
        assertGt(stockIn, maxStockIn * 1e6, "no price pays a second cap at 120 s");
        vm.warp(block.timestamp + LONG_WAIT - SETTLED);
        vm.roll(block.number + (LONG_WAIT - SETTLED) / 2);
        (stockIn, maxStockIn) = _oversell(second, cap);
        assertGt(stockIn, maxStockIn * 1e6, "nor at 600 s");
    }

    function _assertNvdacOversellRatio(uint256 cap) internal {
        (uint256 stockIn, uint256 maxStockIn) = _oversell(second, cap);
        uint256 overPpm = (stockIn - maxStockIn) * 1e6 / maxStockIn;
        assertGe(overPpm, 3_000, "at least 0.30% over the floor's maximum");
        assertLe(overPpm, 4_500, "at most 0.45% over");
    }

    function _loanWithTwoGuards(uint256 stock, uint256 cap) internal {
        uint256[9] memory caps;
        caps[stock] = cap;
        first = _deployGuard(caps);
        second = _deployGuard(caps);
        _standIn(stock);
        _poolAtTheOracle(stock);
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
        _openLoan(stock, 1_600_000e8 * 1e8 / price, 1.02e18);
        _guardOn(first, stock);
        _guardOn(second, stock);
    }

    function _firstSliceThenOracleFollows(uint256 stock, uint256 cap) internal {
        _loanWithTwoGuards(stock, cap);
        assertEq(first.previewProtect(borrower, false, cap).repay, cap, "the first slice is the cap");
        vm.prank(keeper);
        first.protect(borrower, false, cap);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 usdPrice = _spot(stock) * oracle.getReservePrice(USDC_RESERVE) / 1e18;
        vm.mockCall(address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (stock)), abi.encode(usdPrice));
    }

    /// `seconds_` pass with no trade. Then the 60 s TWAP sits at the pool's price and the fee is no higher than
    /// before the sale.
    function _settle(uint256 stock, uint256 seconds_) internal {
        uint256 bandBefore = second.effectiveBand(stock);
        vm.warp(block.timestamp + seconds_);
        vm.roll(block.number + seconds_ / 2);
        TutelaGuard.Plan memory plan = second.previewProtect(borrower, false, type(uint256).max);
        assertApproxEqRel(plan.twapPrice, _spot(stock), 0.0001e18, "the TWAP reached the pool's price");
        assertGe(second.effectiveBand(stock), bandBefore, "the fee has come back down");
    }

    /// Protect at the cap through `g` must revert with Oversell; returns its two amounts.
    function _oversell(TutelaGuard g, uint256 cap) internal returns (uint256 stockIn, uint256 maxStockIn) {
        vm.prank(keeper);
        try g.protect(borrower, false, cap) {
            revert("the slice filled");
        } catch (bytes memory reason) {
            assertEq(bytes4(reason), TutelaGuard.Oversell.selector, "Oversell");
            bytes memory args = new bytes(reason.length - 4);
            for (uint256 i; i < args.length; i++) {
                args[i] = reason[i + 4];
            }
            (stockIn, maxStockIn) = abi.decode(args, (uint256, uint256));
        }
    }

    function _guardOn(TutelaGuard g, uint256 stock) internal {
        guard = g;
        _setup(stock, type(uint256).max);
        vm.prank(borrower);
        g.setRule(1.35e18, 1.6e18);
    }
}
