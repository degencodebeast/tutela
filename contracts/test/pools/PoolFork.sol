// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {StandInStockToken} from "../../src/fork/StandInStockToken.sol";
import {ForkPort} from "../fork/ForkPort.sol";

/// @notice The parts of a stock/USDC pool of the newer Aerodrome CL factory that the measurements use.
/// `fee()` is not a view on these pools: it asks the factory's fee module.
interface ICLPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    function tickSpacing() external view returns (int24);
    function liquidity() external view returns (uint128);
    function fee() external returns (uint24);
    function slot0()
        external
        view
        returns (
            uint160 sqrtPriceX96,
            int24 tick,
            uint16 observationIndex,
            uint16 observationCardinality,
            uint16 observationCardinalityNext,
            bool unlocked
        );
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    function swap(address recipient, bool zeroForOne, int256 amountSpecified, uint160 sqrtPriceLimitX96, bytes calldata data)
        external
        returns (int256 amount0, int256 amount1);
}

interface ICLFactory {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

/// @notice The dynamic swap fee module the factory uses for these pools (names matched by selector on the fork).
interface IDynamicSwapFeeModule {
    function dynamicFeeConfig(address pool) external view returns (uint24 baseFee, uint24 feeCap, uint64 scalingFactor);
    function customFee(address pool) external view returns (uint24);
    function secondsAgo() external view returns (uint32);
    function MAX_FEE_CAP() external view returns (uint24);
    function SCALING_PRECISION() external view returns (uint256);
}

/// @notice Test-only seller: one exact-output swap of stock for `need` USDC, paying at most `maxStockIn`.
/// This is the sale shape of ADR 0002; the guard will do the same call.
contract ExactOutputSeller {
    uint160 internal constant MAX_SQRT_RATIO_LESS_ONE = 1461446703485210103287273052203988822378723970342 - 1;

    error SaleShort(uint256 received, uint256 need);
    error AboveMaxInput(uint256 stockIn, uint256 maxStockIn);
    error NotThePool();

    address private activePool;

    /// Stock is token1 and USDC token0 in all 8 pools, so a sale is a one-for-zero swap.
    function sell(ICLPool pool, uint256 need, uint256 maxStockIn) external returns (uint256 stockIn) {
        activePool = address(pool);
        (int256 amount0, int256 amount1) =
            pool.swap(msg.sender, false, -int256(need), MAX_SQRT_RATIO_LESS_ONE, abi.encode(maxStockIn));
        activePool = address(0);
        if (uint256(-amount0) != need) revert SaleShort(uint256(-amount0), need);
        stockIn = uint256(amount1);
    }

    function uniswapV3SwapCallback(int256, int256 amount1Delta, bytes calldata data) external {
        if (msg.sender != activePool) revert NotThePool();
        uint256 maxStockIn = abi.decode(data, (uint256));
        uint256 owed = uint256(amount1Delta);
        if (owed > maxStockIn) revert AboveMaxInput(owed, maxStockIn);
        StandInStockToken(ICLPool(msg.sender).token1()).mint(msg.sender, owed);
    }
}

/// @notice Shared setup for the pool measurements on the local copy of Base at the pinned block.
/// Fork fact: the stock tokens run natively on Base and Anvil cannot execute them, so every test that moves
/// stock puts the stand-in token (contracts/src/fork/StandInStockToken.sol) at the stock's address. The pool's
/// price, liquidity, ticks, fee and history are the real pool state; only the stock token's code is replaced.
abstract contract PoolFork is Test {
    ICLFactory internal constant CL_FACTORY = ICLFactory(0x9CB220581b91b0C83223012FE69688b92aD07a76);
    IDynamicSwapFeeModule internal constant FEE_MODULE =
        IDynamicSwapFeeModule(0xC0ed888AfE87ed1AcF01D9f19bB850159e3ce434);
    address internal constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    int24 internal constant TICK_SPACING = 10;
    /// The band ceiling: effectiveBand = min(baseBand + charged fee, BAND_CEILING_PPM). Builder decision, 2.5%.
    uint256 internal constant BAND_CEILING_PPM = 25_000;
    /// The TWAP window (builder decision: 60 s).
    uint32 internal constant TWAP_WINDOW = 60;
    uint256 internal constant STOCKS = 8;

    uint256 internal forkBlock;

    function setUp() public virtual {
        forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
    }

    function _stock(uint256 i) internal pure returns (string memory name, address token) {
        if (i == 0) return ("AAPLc", 0xb200000000000000000000C2e324d24d7eEcd1fb);
        if (i == 1) return ("AMZNc", 0xb200000000000000000000d9192b6B456483C2E8);
        if (i == 2) return ("GOOGLc", 0xb2000000000000000000002D0BA3164cc74f58B7);
        if (i == 3) return ("METAc", 0xb2000000000000000000008bC8786B856E61707C);
        if (i == 4) return ("MSFTc", 0xB200000000000000000000Ab99cFa739E253872B);
        if (i == 5) return ("NVDAc", 0xb20000000000000000000078ee7ce2fE4908108C);
        if (i == 6) return ("TSLAc", 0xb2000000000000000000001e800a7f5189430cD0);
        return ("SPCXc", 0xb2000000000000000000007b9fcbd005511aCBd5);
    }

    /// Slice cap per stock in USDC (whole units), measured at the pinned block by
    /// SliceImpact.t.sol test_sliceCap_allEightPools_largestSaleWithinBudgetLeftUnderCeiling.
    function _sliceCapUsdc(uint256 i) internal pure returns (uint256) {
        if (i == 0) return 243_079;
        if (i == 1) return 215_385;
        if (i == 2) return 223_194;
        if (i == 3) return 113_726;
        if (i == 4) return 160_765;
        if (i == 5) return 217_916;
        if (i == 6) return 193_139;
        return 195_144;
    }

    function _pool(uint256 i) internal view returns (ICLPool) {
        (, address token) = _stock(i);
        return ICLPool(CL_FACTORY.getPool(token, USDC, TICK_SPACING));
    }

    /// Puts the stand-in token at every stock address (see the contract note).
    function _etchStandIns() internal {
        bytes memory code = address(new StandInStockToken()).code;
        for (uint256 i; i < STOCKS; ++i) {
            (, address token) = _stock(i);
            vm.etch(token, code);
        }
    }

    /// Mean tick over the last `secondsAgo` seconds, rounded toward negative infinity as the pool's oracle does.
    function _twapTick(ICLPool pool, uint32 secondsAgo) internal view returns (int24) {
        uint32[] memory agos = new uint32[](2);
        agos[0] = secondsAgo;
        (int56[] memory cumulatives,) = pool.observe(agos);
        return _meanTick(cumulatives[1] - cumulatives[0], secondsAgo);
    }

    function _meanTick(int56 delta, uint32 span) internal pure returns (int24 tick) {
        tick = int24(delta / int56(uint56(span)));
        if (delta < 0 && delta % int56(uint56(span)) != 0) tick--;
    }

    /// 1.0001^tick as an 18-decimal number: stock units per USDC unit at that tick (USDC is token0).
    function _tickPriceWad(int256 tick) internal pure returns (uint256 wad) {
        uint256 base = 1.0001e18;
        uint256 exp = tick < 0 ? uint256(-tick) : uint256(tick);
        wad = 1e18;
        while (exp != 0) {
            if (exp & 1 == 1) wad = wad * base / 1e18;
            base = base * base / 1e18;
            exp >>= 1;
        }
        if (tick < 0) wad = 1e36 / wad;
    }

    /// Stock units the sale may pay at most for `need` USDC with the price floor at `referenceTick` less `bandPpm`.
    function _maxStockIn(uint256 need, int24 referenceTick, uint256 bandPpm) internal pure returns (uint256) {
        return Math.mulDiv(need * 1e6, _tickPriceWad(referenceTick), (1e6 - bandPpm) * 1e18, Math.Rounding.Ceil);
    }
}
