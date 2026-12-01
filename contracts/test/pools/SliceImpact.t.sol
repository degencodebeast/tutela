// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console2} from "forge-std/console2.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PoolFork, ICLPool, ExactOutputSeller} from "./PoolFork.sol";

/// R15 and R58 (swap-cost test): for each stock, the largest sale (USDC out) whose price impact stays inside
/// each impact budget. Impact is the sale's average price before the fee against the pool price before the sale;
/// the fee is the one the sale pays (pool.fee(), see ChargedFee.t.sol). The slice cap per stock is the size at
/// the impact budget left under the band ceiling. Uses the stand-in stock token (see PoolFork).
contract SliceImpactForkTest is PoolFork {
    uint256[5] internal budgetsPpm = [uint256(2_500), 5_000, 7_500, 10_000, 15_000];
    uint256 internal constant STEP = 100e6; // search stops within 100 USDC or 1%

    ExactOutputSeller internal seller;

    function setUp() public override {
        super.setUp();
        _etchStandIns();
        seller = new ExactOutputSeller();
    }

    function test_sliceImpact_allEightPools_largestSalePerImpactBudget() public {
        for (uint256 i; i < STOCKS; ++i) {
            (string memory name,) = _stock(i);
            ICLPool pool = _pool(i);
            uint256 previous;
            console2.log(string.concat(name, " fee ppm / pool USDC"), pool.fee(), IERC20(USDC).balanceOf(address(pool)));
            for (uint256 b; b < budgetsPpm.length; ++b) {
                uint256 largest = _largestSaleWithin(pool, budgetsPpm[b]);
                assertGe(largest, previous, name);
                previous = largest;
                console2.log("  impact budget ppm / largest sale USDC", budgetsPpm[b], largest / 1e6);
            }
        }
    }

    /// Sanity check of the impact measure: a tiny sale has almost no impact, a large one has more.
    function test_impact_growsWithSaleSize() public {
        ICLPool pool = _pool(5);
        uint256 tiny = _impactPpm(pool, 10e6);
        uint256 large = _impactPpm(pool, 50_000e6);
        assertLe(tiny, 10);
        assertGt(large, tiny);
    }

    function _largestSaleWithin(ICLPool pool, uint256 budgetPpm) internal returns (uint256 lo) {
        uint256 hi = IERC20(USDC).balanceOf(address(pool));
        if (_impactPpm(pool, hi - 1) <= budgetPpm) return hi - 1;
        while (hi - lo > Math.max(STEP, lo / 100)) {
            uint256 mid = (lo + hi) / 2;
            if (_impactPpm(pool, mid) <= budgetPpm) lo = mid;
            else hi = mid;
        }
    }

    /// Impact of one exact-output sale of `need` USDC, in ppm; type(uint256).max if the pool cannot fill it.
    function _impactPpm(ICLPool pool, uint256 need) internal returns (uint256) {
        uint256 snap = vm.snapshotState();
        uint24 fee = pool.fee();
        (uint160 sqrtPrice,,,,,) = pool.slot0();
        uint256 stockIn;
        try seller.sell(pool, need, type(uint256).max) returns (uint256 paid) {
            stockIn = paid;
        } catch {
            vm.revertToState(snap);
            return type(uint256).max;
        }
        vm.revertToState(snap);
        uint256 netIn = stockIn * (1e6 - fee) / 1e6;
        // Pool price before the sale in stock units per USDC unit, x 2^96.
        uint256 priceX96 = Math.mulDiv(sqrtPrice, sqrtPrice, 1 << 96);
        // Sale price over pool price (both in USDC per stock unit), in ppm.
        uint256 ratioPpm = Math.mulDiv(priceX96, need * 1e6, netIn << 96);
        return ratioPpm >= 1e6 ? 0 : 1e6 - ratioPpm;
    }
}
