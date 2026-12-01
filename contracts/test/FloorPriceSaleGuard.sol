// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeLoan} from "../src/AaveV4Money.sol";

/// @notice Test only. The guard with a stand-in sale exactly at the floor: a buyer takes the whole slice (the
/// most the floor allows) and pays exactly the need. No stock is left to resupply, so the health factor lands
/// where the guard predicts. The tests of the guard's sizing use it; the real sale is on the stock's pool.
contract FloorPriceSaleGuard is TutelaGuard {
    using SafeERC20 for IERC20;

    address public immutable buyer;
    /// Stock the last sale took, for the tests.
    uint256 public lastStockSold;

    constructor(
        address spoke_,
        address giver_,
        address taker_,
        address morpho_,
        address[9] memory pools_,
        uint256[9] memory sliceCaps_,
        address feeRecipient_,
        address owner_,
        address buyer_
    ) TutelaGuard(spoke_, giver_, taker_, morpho_, pools_, sliceCaps_, feeRecipient_, owner_) {
        buyer = buyer_;
    }

    function _sell(uint256 stock, uint256 maxStockIn, uint256 need) internal override returns (uint256) {
        ISpokeLoan loan = ISpokeLoan(address(spoke));
        lastStockSold = maxStockIn;
        IERC20(loan.getReserve(stock).underlying).safeTransfer(buyer, maxStockIn);
        IERC20(loan.getReserve(7).underlying).safeTransferFrom(buyer, address(this), need);
        return maxStockIn;
    }
}
