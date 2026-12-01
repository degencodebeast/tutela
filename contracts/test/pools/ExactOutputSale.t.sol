// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolFork, ICLPool, ExactOutputSeller} from "./PoolFork.sol";

/// R49 (sale leg): an exact-output sale for a fixed USDC amount, with the maximum stock input set from a floor,
/// works on the stock/USDC tick-spacing-10 pool of every stock. Stand-in stock token (see PoolFork).
contract ExactOutputSaleForkTest is PoolFork {
    uint256 internal constant NEED = 1_000e6; // 1,000 USDC

    ExactOutputSeller internal seller;
    address internal receiver = makeAddr("receiver");
    ICLPool[8] internal pools;
    uint256[8] internal maxStockIn;
    uint256[8] internal maxStockInAtCap;
    uint256 internal usdcAtStart; // read in setUp so the cap sale stays the first touch of USDC

    function setUp() public override {
        super.setUp();
        _etchStandIns();
        seller = new ExactOutputSeller();
        usdcAtStart = IERC20(USDC).balanceOf(address(this));
        for (uint256 i; i < STOCKS; ++i) {
            pools[i] = _pool(i);
            maxStockIn[i] = _maxStockIn(NEED, _twapTick(pools[i], TWAP_WINDOW), BAND_CEILING_PPM);
            maxStockInAtCap[i] = _maxStockIn(_sliceCapUsdc(i) * 1e6, _twapTick(pools[i], TWAP_WINDOW), BAND_CEILING_PPM);
        }
    }

    function test_exactOutputSale_allEightPools_paysExactNeedWithinMaxInput() public {
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name, address token) = _stock(i);
            ICLPool pool = _pool(i);
            assertTrue(address(pool) != address(0), name);
            assertEq(pool.token0(), USDC, name);
            assertEq(pool.token1(), token, name);
            assertEq(pool.tickSpacing(), TICK_SPACING, name);

            uint256 maxIn = _maxStockIn(NEED, _twapTick(pool, TWAP_WINDOW), BAND_CEILING_PPM);
            uint256 usdcBefore = IERC20(USDC).balanceOf(receiver);
            vm.prank(receiver);
            uint256 stockIn = seller.sell(pool, NEED, maxIn);

            assertEq(IERC20(USDC).balanceOf(receiver) - usdcBefore, NEED, name);
            assertLe(stockIn, maxIn, name);
            console2.log(string.concat(name, " pool"), address(pool));
            console2.log("  stock in (1e-8) / max in", stockIn, maxIn);
        }
    }

    // Swap gas, one test per pool: setUp does every read, so the sale is the first touch of the pool, the fee
    // module, the factory and USDC in the test's transaction (cold gas).
    function test_saleGas_aaplc() public {
        _logColdSaleGas(0);
    }

    function test_saleGas_amznc() public {
        _logColdSaleGas(1);
    }

    function test_saleGas_googlc() public {
        _logColdSaleGas(2);
    }

    function test_saleGas_metac() public {
        _logColdSaleGas(3);
    }

    function test_saleGas_msftc() public {
        _logColdSaleGas(4);
    }

    function test_saleGas_nvdac() public {
        _logColdSaleGas(5);
    }

    function test_saleGas_tslac() public {
        _logColdSaleGas(6);
    }

    function test_saleGas_spcxc() public {
        _logColdSaleGas(7);
    }

    // Swap gas of a sale at each stock's slice cap, cold as above. The cap sale fits under the band ceiling.

    function test_capSaleGas_aaplc() public {
        _logColdCapSaleGas(0);
    }

    function test_capSaleGas_amznc() public {
        _logColdCapSaleGas(1);
    }

    function test_capSaleGas_googlc() public {
        _logColdCapSaleGas(2);
    }

    function test_capSaleGas_metac() public {
        _logColdCapSaleGas(3);
    }

    function test_capSaleGas_msftc() public {
        _logColdCapSaleGas(4);
    }

    function test_capSaleGas_nvdac() public {
        _logColdCapSaleGas(5);
    }

    function test_capSaleGas_tslac() public {
        _logColdCapSaleGas(6);
    }

    function test_capSaleGas_spcxc() public {
        _logColdCapSaleGas(7);
    }

    function _logColdCapSaleGas(uint256 i) internal {
        uint256 need = _sliceCapUsdc(i) * 1e6;
        uint256 gasBefore = gasleft();
        uint256 stockIn = seller.sell(pools[i], need, maxStockInAtCap[i]);
        uint256 gasUsed = gasBefore - gasleft();
        assertLe(stockIn, maxStockInAtCap[i]);
        assertEq(IERC20(USDC).balanceOf(address(this)) - usdcAtStart, _sliceCapUsdc(i) * 1e6);
        (string memory name,) = _stock(i);
        console2.log(string.concat(name, " cold sale gas at the slice cap, USDC"), gasUsed, need / 1e6);
    }

    function _logColdSaleGas(uint256 i) internal {
        ICLPool pool = pools[i];
        uint256 maxIn = maxStockIn[i];
        uint256 gasBefore = gasleft();
        uint256 stockIn = seller.sell(pool, NEED, maxIn);
        uint256 gasUsed = gasBefore - gasleft();
        assertLe(stockIn, maxIn);
        (string memory name,) = _stock(i);
        console2.log(string.concat(name, " cold sale gas for 1,000 USDC"), gasUsed);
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
