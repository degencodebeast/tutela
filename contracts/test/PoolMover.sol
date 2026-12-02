// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICLPool} from "../src/AerodromeCL.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";

interface IPoolPrice {
    function slot0() external view returns (uint160, int24, uint16, uint16, uint16, bool);
}

/// @notice Test only: moves a stock/USDC pool's price to a target, as any trader can. Selling stand-in stock
/// (minted) makes the stock cheaper; buying stock with USDC (sent to this contract first) makes it dearer.
contract PoolMover {
    using SafeERC20 for IERC20;

    /// Moves the pool to `sqrtPriceX96` (token1 per token0 = stock units per USDC unit, Q96).
    function moveTo(ICLPool pool, uint160 sqrtPriceX96) external {
        (uint160 now_,,,,,) = IPoolPrice(address(pool)).slot0();
        if (sqrtPriceX96 == now_) return;
        // A higher sqrt price is more stock per USDC: sell stock (one for zero). Lower: buy stock with USDC.
        bool buyStock = sqrtPriceX96 < now_;
        // The stand-in starts with no balance at the pool, so give the pool stock to pay out.
        if (buyStock) StandInStockToken(pool.token1()).mint(address(pool), 1e30);
        pool.swap(address(this), buyStock, type(int128).max, sqrtPriceX96, "");
    }

    function uniswapV3SwapCallback(int256 usdcDelta, int256 stockDelta, bytes calldata) external {
        if (stockDelta > 0) StandInStockToken(ICLPool(msg.sender).token1()).mint(msg.sender, uint256(stockDelta));
        if (usdcDelta > 0) IERC20(ICLPool(msg.sender).token0()).safeTransfer(msg.sender, uint256(usdcDelta));
    }
}
