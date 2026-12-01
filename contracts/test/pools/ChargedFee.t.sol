// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {PoolFork, ICLPool, ExactOutputSeller} from "./PoolFork.sol";

/// Charged fee: which call returns the fee a sale actually pays, how the fee module sets it, and its maximum.
/// The sales use the stand-in stock token (see PoolFork); the fee reads do not move stock.
contract ChargedFeeForkTest is PoolFork {
    uint256 internal constant SMALL_NEED = 100e6; // 100 USDC: stays inside the current tick range
    uint256 internal constant LARGE_NEED = 20_000e6; // 20,000 USDC: crosses ticks
    uint24 internal constant MEASURED_FEE_CAP = 50_000; // 5%, read from the module at the pinned block

    ExactOutputSeller internal seller;

    function setUp() public override {
        super.setUp();
        _etchStandIns();
        seller = new ExactOutputSeller();
    }

    /// The fee module sets fee = min(baseFee + |tick - mean tick over secondsAgo| x scalingFactor / 1e6, feeCap).
    function test_poolFee_allEightPools_matchesDynamicFeeModuleRule() public {
        uint32 window = FEE_MODULE.secondsAgo();
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name,) = _stock(i);
            ICLPool pool = _pool(i);
            (uint24 baseFee, uint24 feeCap, uint64 scalingFactor) = FEE_MODULE.dynamicFeeConfig(address(pool));
            (, int24 tick,,,,) = pool.slot0();
            uint256 deviation = _absDiff(tick, _twapTick(pool, window));

            assertEq(pool.fee(), _moduleRule(pool), name);
            assertEq(FEE_MODULE.customFee(address(pool)), baseFee, name);
            console2.log(string.concat(name, " fee ppm / base / deviation ticks"), pool.fee(), baseFee, deviation);
            console2.log("  scaling (1e-6 ppm per tick) / fee cap ppm", scalingFactor, feeCap);
        }
        console2.log("module secondsAgo", window);
    }

    /// The fee a sale pays equals pool.fee() read in the same block before the sale.
    function test_sale_allEightPools_paysPoolFeeReadBeforeTheSale() public {
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name,) = _stock(i);
            ICLPool pool = _pool(i);
            uint24 fee = pool.fee();
            (uint160 sqrtBefore,,,,,) = pool.slot0();
            uint128 liquidity = pool.liquidity();

            uint256 stockIn = seller.sell(pool, SMALL_NEED, type(uint256).max);

            (uint160 sqrtAfter,,,,,) = pool.slot0();
            assertEq(pool.liquidity(), liquidity, "sale left the tick range");
            // Stock (token1) owed for the price move alone, before the fee.
            uint256 netIn = Math.mulDiv(liquidity, sqrtAfter - sqrtBefore, 1 << 96, Math.Rounding.Ceil);
            uint256 feePaid = stockIn - netIn;
            uint256 expectedFee = Math.mulDiv(netIn, fee, 1e6 - fee, Math.Rounding.Ceil);
            assertApproxEqAbs(feePaid, expectedFee, 1, name);
            console2.log(string.concat(name, " fee() ppm / paid ppm of input"), fee, feePaid * 1e6 / stockIn);
        }
    }

    /// The module's hard cap and every pool's cap: the most a sale can be charged.
    function test_maxFee_moduleAndAllEightPools_isFivePercent() public {
        assertEq(FEE_MODULE.MAX_FEE_CAP(), MEASURED_FEE_CAP);
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name,) = _stock(i);
            (, uint24 feeCap,) = FEE_MODULE.dynamicFeeConfig(address(_pool(i)));
            assertEq(feeCap, MEASURED_FEE_CAP, name);
        }
    }

    /// A large sale does not change the fee for a later sale in the same block; from the next block on, the
    /// moved tick raises it. So a push in the protect transaction cannot raise its fee, but a push one block
    /// earlier can (the sandwich bound in ADR 0003 assumes the fee can reach the ceiling).
    function test_largeSale_allEightPools_raisesTheFeeFromTheNextBlockOnly() public {
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name,) = _stock(i);
            ICLPool pool = _pool(i);
            uint256 snap = vm.snapshotState();
            uint24 before = pool.fee();
            seller.sell(pool, LARGE_NEED, type(uint256).max);
            uint24 sameBlock = pool.fee();
            vm.roll(block.number + 1);
            vm.warp(block.timestamp + 1);
            uint24 nextBlock = pool.fee();
            uint256 nextBlockRule = _moduleRule(pool);
            vm.revertToState(snap);

            assertEq(sameBlock, before, name);
            assertGt(nextBlock, before, name);
            assertEq(nextBlock, nextBlockRule, name);
            console2.log(string.concat(name, " fee ppm before / same block / next block after a 20,000 USDC sale"));
            console2.log("  ", before, sameBlock, nextBlock);
        }
    }

    /// The module rule with the slot0 tick. It holds when no swap ran earlier in the same block (see
    /// test_largeSale_allEightPools_raisesTheFeeFromTheNextBlockOnly: inside a block the fee stays at its value
    /// before the block's first swap).
    function _moduleRule(ICLPool pool) internal view returns (uint256) {
        (uint24 baseFee, uint24 feeCap, uint64 scalingFactor) = FEE_MODULE.dynamicFeeConfig(address(pool));
        (, int24 tick,,,,) = pool.slot0();
        uint256 deviation = _absDiff(tick, _twapTick(pool, FEE_MODULE.secondsAgo()));
        return Math.min(baseFee + deviation * scalingFactor / FEE_MODULE.SCALING_PRECISION(), feeCap);
    }

    function _absDiff(int24 a, int24 b) internal pure returns (uint256) {
        return a > b ? uint256(int256(a) - int256(b)) : uint256(int256(b) - int256(a));
    }
}
