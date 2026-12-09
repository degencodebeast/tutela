// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {IGiver} from "../src/AaveV4Money.sol";
import {GuardFork} from "./GuardFork.sol";

/// Seam 1 on the local copy of Base, at the pinned block in config/tutela.json: the unsold rest of the slice when
/// the Giver's supply on behalf fails (ADR 0005). The rest goes to the borrower's wallet and protect still repays.
contract TutelaGuardResupplyFallbackForkTest is GuardFork {
    bytes32 constant RECEIPT_TOPIC = keccak256(
        "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)"
    );

    /// The receipt's data fields, in event order (the borrower, stock and caller are topics).
    struct ReceiptData {
        uint256 repay;
        uint256 stockWithdrawn;
        uint256 stockSold;
        uint256 stockResupplied;
        uint256 usdcReceived;
        uint256 oraclePrice;
        uint256 twapPrice;
        uint256 floorPrice;
        uint256 fee;
        uint256 tip;
        uint256 healthFactorBefore;
        uint256 healthFactorAfter;
    }

    /// The Giver refuses the supply (as for a full add cap): the preview passes, and protect repays the debt, raises
    /// the health factor to the plan, sends the unsold rest to the borrower's wallet, and clears the Giver approval.
    function test_protect_giverSupplyRefused_repaysAndSendsTheRestToTheWallet() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        vm.mockCallRevert(GIVER, abi.encodeWithSelector(IGiver.supplyOnBehalfOf.selector), bytes("SUPPLY_REFUSED"));

        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        address pool = guard.pool(NVDAC);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 walletBefore = stock.balanceOf(borrower);
        uint256 debtBefore = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        assertLt(hfBefore, 1.15e18, "loan under the trigger");

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertApproxEqAbs(debtBefore - LOAN.getUserTotalDebt(USDC_RESERVE, borrower), plan.repay, 1, "debt repaid");
        assertGe(hfAfter, 1.15e18, "loan back over the trigger");
        assertApproxEqRel(hfAfter, plan.healthFactorAfter, 1e12, "health factor of the plan");
        assertEq(stock.balanceOf(borrower) - walletBefore, plan.slice - sold, "the rest is in the wallet");
        assertEq(stock.allowance(address(guard), GIVER), 0, "no Giver approval left");
        assertEq(_usdcOf(address(guard)), 0, "guard holds no USDC");
        assertEq(stock.balanceOf(address(guard)), 0, "guard holds no stock");

        ReceiptData memory r = _receipt();
        assertEq(r.stockWithdrawn, plan.slice, "receipt: withdrawn");
        assertEq(r.stockSold, sold, "receipt: sold");
        assertEq(r.stockResupplied, 0, "receipt: nothing resupplied");
        assertEq(r.healthFactorAfter, hfAfter, "receipt: health factor after");
    }

    function _receipt() internal returns (ReceiptData memory r) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(guard) && logs[i].topics[0] == RECEIPT_TOPIC) {
                return abi.decode(logs[i].data, (ReceiptData));
            }
        }
        revert("no receipt");
    }
}
