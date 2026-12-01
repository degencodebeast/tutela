// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ISpokeLoan, ISpokeOracle} from "../src/AaveV4Money.sol";

/// @notice Test only. The guard with a stand-in sale: a buyer pays exactly `need` USDC for the guarded stock at
/// the Aave oracle price. The real sale (an exact-output swap on the stock's pool) replaces `_sell` later; the
/// money path around it is the guard's own.
contract OraclePriceSaleGuard is TutelaGuard {
    using SafeERC20 for IERC20;

    address public immutable buyer;
    /// Stock the last sale took, for the tests.
    uint256 public lastStockSold;

    error SaleAboveMaxInput(uint256 stockIn, uint256 maxStockIn);

    constructor(
        address spoke_,
        address giver_,
        address taker_,
        address morpho_,
        uint256[9] memory sliceCaps_,
        address owner_,
        address buyer_
    ) TutelaGuard(spoke_, giver_, taker_, morpho_, sliceCaps_, owner_) {
        buyer = buyer_;
    }

    function _sell(uint256 stock, uint256 maxStockIn, uint256 need) internal override {
        ISpokeLoan loan = ISpokeLoan(address(spoke));
        ISpokeOracle oracle = ISpokeOracle(loan.ORACLE());
        ISpokeLoan.Reserve memory stockReserve = loan.getReserve(stock);
        ISpokeLoan.Reserve memory usdcReserve = loan.getReserve(7);
        uint256 stockIn = Math.mulDiv(
            need * oracle.getReservePrice(7),
            10 ** stockReserve.decimals,
            oracle.getReservePrice(stock) * 10 ** usdcReserve.decimals,
            Math.Rounding.Ceil
        );
        if (stockIn > maxStockIn) revert SaleAboveMaxInput(stockIn, maxStockIn);
        lastStockSold = stockIn;
        IERC20(stockReserve.underlying).safeTransfer(buyer, stockIn);
        IERC20(usdcReserve.underlying).safeTransferFrom(buyer, address(this), need);
    }
}
