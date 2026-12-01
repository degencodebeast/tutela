// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {IAaveSpoke, IGiverPositionManager, ITakerPositionManager} from "./AaveV4.sol";

/// @notice Test-only caller that runs the Aave steps of the money path in one call, in the order protect
/// will use: repay through the Giver, withdraw through the Taker, supply the leftover back through the
/// Giver. No guard logic: every amount comes from the test.
contract MoneyPathProbe {
    IAaveSpoke public immutable spoke;
    IGiverPositionManager public immutable giver;
    ITakerPositionManager public immutable taker;

    constructor(IAaveSpoke spoke_, IGiverPositionManager giver_, ITakerPositionManager taker_) {
        spoke = spoke_;
        giver = giver_;
        taker = taker_;
    }

    function repayWithdrawResupply(
        address borrower,
        uint256 debtReserve,
        uint256 repayAmount,
        uint256 stockReserve,
        uint256 withdrawAmount,
        uint256 resupplyAmount
    ) external {
        if (repayAmount > 0) {
            IERC20(spoke.getReserve(debtReserve).underlying).approve(address(giver), repayAmount);
            giver.repayOnBehalfOf(address(spoke), debtReserve, repayAmount, borrower);
        }
        if (withdrawAmount > 0) {
            taker.withdrawOnBehalfOf(address(spoke), stockReserve, withdrawAmount, borrower);
        }
        if (resupplyAmount > 0) {
            IERC20(spoke.getReserve(stockReserve).underlying).approve(address(giver), resupplyAmount);
            giver.supplyOnBehalfOf(address(spoke), stockReserve, resupplyAmount, borrower);
        }
    }
}
