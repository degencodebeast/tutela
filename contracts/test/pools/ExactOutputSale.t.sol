// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolFork, ICLPool, ExactOutputSeller} from "./PoolFork.sol";

/// R49 (sale leg): an exact-output sale for a fixed USDC amount, with the maximum stock input set from a floor,
/// works on the stock/USDC tick-spacing-10 pool of every stock. Stand-in stock token (see PoolFork).
contract ExactOutputSaleForkTest is PoolFork {
    uint256 internal constant NEED = 1_000e6; // 1,000 USDC
    uint256 internal constant BAND_PPM = 20_000; // 2%, the band ceiling
    uint32 internal constant WINDOW = 60;

    ExactOutputSeller internal seller;
    address internal receiver = makeAddr("receiver");

    function setUp() public override {
        super.setUp();
        _etchStandIns();
        seller = new ExactOutputSeller();
    }

    function test_exactOutputSale_allEightPools_paysExactNeedWithinMaxInput() public {
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name, address token) = _stock(i);
            ICLPool pool = _pool(i);
            assertTrue(address(pool) != address(0), name);
            assertEq(pool.token0(), USDC, name);
            assertEq(pool.token1(), token, name);
            assertEq(pool.tickSpacing(), TICK_SPACING, name);

            uint256 maxIn = _maxStockIn(NEED, _twapTick(pool, WINDOW), BAND_PPM);
            uint256 usdcBefore = IERC20(USDC).balanceOf(receiver);
            vm.prank(receiver);
            uint256 gasBefore = gasleft();
            uint256 stockIn = seller.sell(pool, NEED, maxIn);
            uint256 gasUsed = gasBefore - gasleft();

            assertEq(IERC20(USDC).balanceOf(receiver) - usdcBefore, NEED, name);
            assertLe(stockIn, maxIn, name);
            console2.log(string.concat(name, " pool"), address(pool));
            console2.log("  stock in (1e-8) / max in / swap gas", stockIn, maxIn, gasUsed);
        }
    }

    function test_exactOutputSale_allEightPools_revertsWhenMaxInputBelowCost() public {
        for (uint256 i; i < STOCKS; ++i) {
            ICLPool pool = _pool(i);
            uint256 snap = vm.snapshotState();
            uint256 stockIn = seller.sell(pool, NEED, type(uint256).max);
            vm.revertToState(snap);

            vm.expectRevert(abi.encodeWithSelector(ExactOutputSeller.AboveMaxInput.selector, stockIn, stockIn - 1));
            seller.sell(pool, NEED, stockIn - 1);
        }
    }
}
