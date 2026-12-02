// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The parts of a stock/USDC pool of the newer Aerodrome CL factory
/// (0x9CB220581b91b0C83223012FE69688b92aD07a76) that protect uses. In all 8 pools USDC is token0 and the stock is
/// token1 (FORK_FACTS.md, Pools). The pool calls `uniswapV3SwapCallback` on the swap's caller for the input.
interface ICLPool {
    function token0() external view returns (address);
    function token1() external view returns (address);
    /// The fee the next swap in this block charges, in ppm. The pool does not declare it view, but it only reads:
    /// it asks the factory's dynamic swap fee module by staticcall, so a view call works (FORK_FACTS.md, Pools).
    function fee() external view returns (uint24);
    /// Tick cumulatives at each `secondsAgos`; the mean tick over a window is their difference over its length.
    function observe(uint32[] calldata secondsAgos)
        external
        view
        returns (int56[] memory tickCumulatives, uint160[] memory secondsPerLiquidityCumulativeX128s);
    /// A negative `amountSpecified` asks for exactly that much output. Returns the pool's balance changes.
    function swap(
        address recipient,
        bool zeroForOne,
        int256 amountSpecified,
        uint160 sqrtPriceLimitX96,
        bytes calldata data
    ) external returns (int256 amount0, int256 amount1);
}
