// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {IGiver} from "../src/AaveV4Money.sol";
import {GuardFork} from "./GuardFork.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";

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
        assertFalse(plan.restToWallet, "the stock reserve is not frozen: the preview plans the resupply");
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

    /// The guarded stock's reserve is frozen (set through the spoke's real config setter, with the access manager's
    /// permission check mocked as the governance stand-in). Aave then refuses a supply, so the preview passes with the
    /// rest-to-wallet flag, and protect repays, sends the rest to the wallet and lands on the preview's health factor.
    function test_frozenStock_previewFlagsTheRestToWallet_andProtectSendsItThere() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        _freeze(NVDAC);
        _assertAaveRefusesASupply(NVDAC);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertTrue(plan.restToWallet, "the preview flags the rest to the wallet");

        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        address pool = guard.pool(NVDAC);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 walletBefore = stock.balanceOf(borrower);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 debtBefore = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        assertGt(sold, 0, "sold stock");
        assertLt(sold, plan.slice, "sold less than the slice");
        assertApproxEqAbs(debtBefore - LOAN.getUserTotalDebt(USDC_RESERVE, borrower), plan.repay, 1, "debt repaid");
        assertApproxEqAbs(suppliedBefore - LOAN.getUserSuppliedAssets(NVDAC, borrower), plan.slice, 1, "the slice left");
        assertEq(stock.balanceOf(borrower) - walletBefore, plan.slice - sold, "the rest is in the wallet");
        assertApproxEqRel(hfAfter, plan.healthFactorAfter, 1e12, "health factor of the preview");
        assertEq(stock.allowance(address(guard), GIVER), 0, "no Giver approval");
        assertEq(stock.balanceOf(address(guard)), 0, "guard holds no stock");

        ReceiptData memory r = _receipt();
        assertEq(r.stockWithdrawn, plan.slice, "receipt: withdrawn");
        assertEq(r.stockSold, sold, "receipt: sold");
        assertEq(r.stockResupplied, 0, "receipt: nothing resupplied");
    }

    /// The Giver refuses the supply and the stock token also refuses the transfer to the borrower (a block list or a
    /// pause on the token): protect reverts with the token's error, and nothing moves. The loan, the guard's balances
    /// and its approvals to the Giver and the pool are as before the call.
    function test_protect_giverRefused_andWalletTransferRefused_revertsWithNothingLeft() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        address pool = guard.pool(NVDAC);
        vm.mockCallRevert(GIVER, abi.encodeWithSelector(IGiver.supplyOnBehalfOf.selector), bytes("SUPPLY_REFUSED"));
        vm.mockCallRevert(
            address(stock), abi.encodeWithSelector(IERC20.transfer.selector, borrower), bytes("TOKEN_BLOCKED")
        );
        uint256 debtBefore = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 walletBefore = stock.balanceOf(borrower);

        vm.prank(keeper);
        vm.expectRevert(bytes("TOKEN_BLOCKED"));
        guard.protect(borrower, false, type(uint256).max);

        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debtBefore, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), suppliedBefore, "stock still supplied");
        assertEq(stock.balanceOf(borrower), walletBefore, "wallet unchanged");
        assertEq(stock.balanceOf(address(guard)), 0, "guard holds no stock");
        assertEq(_usdcOf(address(guard)), 0, "guard holds no USDC");
        assertEq(stock.allowance(address(guard), GIVER), 0, "no stock approval to the Giver");
        assertEq(stock.allowance(address(guard), pool), 0, "no stock approval to the pool");
        assertEq(IERC20(USDC).allowance(address(guard), GIVER), 0, "no USDC approval to the Giver");
        assertEq(IERC20(USDC).allowance(address(guard), MORPHO), 0, "no USDC approval to Morpho");
    }

    /// A paused guarded stock is still refused before anything moves: only the frozen flag lets the preview pass.
    function test_pausedStock_isStillRefused() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        _allowGovernance();
        IAaveSpoke.ReserveConfig memory config = IAaveSpoke(SPOKE).getReserveConfig(NVDAC);
        config.paused = true;
        config.frozen = true;
        IAaveSpoke(SPOKE).updateReserveConfig(NVDAC, config);
        vm.expectRevert(abi.encodeWithSignature("ReservePaused(uint256)", NVDAC));
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.prank(keeper);
        vm.expectRevert(abi.encodeWithSignature("ReservePaused(uint256)", NVDAC));
        guard.protect(borrower, false, type(uint256).max);
    }

    /// Governance stand-in: the access manager lets this test call the spoke's config setters.
    function _allowGovernance() internal {
        vm.mockCall(
            IAaveSpoke(SPOKE).authority(),
            abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector),
            abi.encode(true, 0)
        );
    }

    function _freeze(uint256 reserveId) internal {
        _allowGovernance();
        IAaveSpoke.ReserveConfig memory config = IAaveSpoke(SPOKE).getReserveConfig(reserveId);
        config.frozen = true;
        IAaveSpoke(SPOKE).updateReserveConfig(reserveId, config);
        config = IAaveSpoke(SPOKE).getReserveConfig(reserveId);
        assertTrue(config.frozen && !config.paused, "frozen, not paused");
    }

    /// Aave's own rule, read on the fork: a frozen reserve takes no new supply.
    function _assertAaveRefusesASupply(uint256 reserveId) internal {
        address someone = makeAddr("someone");
        StandInStockToken token = StandInStockToken(LOAN.getReserve(reserveId).underlying);
        token.mint(someone, 1e8);
        vm.startPrank(someone);
        token.approve(SPOKE, 1e8);
        vm.expectRevert();
        IAaveSpoke(SPOKE).supply(reserveId, 1e8, someone);
        vm.stopPrank();
    }

    function _receipt() internal view returns (ReceiptData memory r) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(guard) && logs[i].topics[0] == RECEIPT_TOPIC) {
                return abi.decode(logs[i].data, (ReceiptData));
            }
        }
        revert("no receipt");
    }
}
