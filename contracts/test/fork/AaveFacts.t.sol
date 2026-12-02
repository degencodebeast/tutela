// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {StandInStockToken} from "../../src/fork/StandInStockToken.sol";
import {
    IAaveSpoke,
    IAaveHub,
    IAaveOracle,
    IAaveLiquidationLogic,
    IAccessManagerCanCall,
    IGiverPositionManager,
    ITakerPositionManager
} from "./AaveV4.sol";
import {MoneyPathProbe} from "./MoneyPathProbe.sol";
import {ForkPort} from "./ForkPort.sol";

/// Aave facts on the local copy of Base (scripts/start-fork.sh) at the pinned block in config/tutela.json.
/// Bare Aave behaviour that the money path assumes; no guard logic. Results go to FORK_FACTS.md, Aave section.
contract AaveFactsForkTest is Test {
    IAaveSpoke constant SPOKE = IAaveSpoke(0x17905Db0e4A3514467539956c084180616AE7B8D);
    IGiverPositionManager constant GIVER = IGiverPositionManager(0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08);
    ITakerPositionManager constant TAKER = ITakerPositionManager(0x8481204E528735aF2F3391AD98f36E757A56D695);
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address constant POLICY_REGISTRY = 0x8453000000000000000000000000000000000002;

    uint256 constant AAPLC = 0;
    uint256 constant NVDAC = 5;
    uint256 constant USDC = 7;
    uint256 constant SPCXC = 8;

    MoneyPathProbe probe;
    IAaveOracle oracle;
    IERC20 usdc;

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        probe = new MoneyPathProbe(SPOKE, GIVER, TAKER);
        oracle = IAaveOracle(SPOKE.ORACLE());
        usdc = IERC20(SPOKE.getReserve(USDC).underlying);
    }

    // ---------------------------------------------------------------- withdraw under health factor 1

    function test_loanUnderOne_repayThenWithdrawKeepingHealthAtLeastOne_isAllowed() public {
        address borrower = _underOneLoan();
        uint256 hfBefore = SPOKE.getUserAccountData(borrower).healthFactor;
        uint256 debtBefore = SPOKE.getUserTotalDebt(USDC, borrower);
        uint256 suppliedBefore = SPOKE.getUserSuppliedAssets(NVDAC, borrower);
        uint256 repay = debtBefore * 3 / 10;
        uint256 slice = _stockForHealthAfterWithdraw(borrower, repay, NVDAC, 1.02e18);

        _grantProbe(borrower, NVDAC, slice);
        _fundProbe(repay);
        probe.repayWithdrawResupply(borrower, USDC, repay, NVDAC, slice, slice / 2);

        uint256 hfAfter = SPOKE.getUserAccountData(borrower).healthFactor;
        assertGt(hfAfter, 1e18, "health factor after the call");
        assertGt(hfAfter, hfBefore, "health factor rose");
        assertApproxEqAbs(SPOKE.getUserTotalDebt(USDC, borrower), debtBefore - repay, 1, "debt fell by the repay");
        assertApproxEqAbs(
            SPOKE.getUserSuppliedAssets(NVDAC, borrower), suppliedBefore - slice + slice / 2, 2, "leftover resupplied"
        );
    }

    function test_loanUnderOne_withdrawLeavingHealthUnderOne_isRefusedEvenWhenResupplyFollows() public {
        address borrower = _underOneLoan();
        uint256 repay = SPOKE.getUserTotalDebt(USDC, borrower) * 3 / 10;
        uint256 slice = _stockForHealthAfterWithdraw(borrower, repay, NVDAC, 0.98e18);

        _grantProbe(borrower, NVDAC, slice);
        _fundProbe(repay);
        // The whole slice goes back in the same call, but Aave checks the health factor at the withdraw.
        vm.expectRevert(IAaveSpoke.HealthFactorBelowThreshold.selector);
        probe.repayWithdrawResupply(borrower, USDC, repay, NVDAC, slice, slice);
    }

    function test_loanUnderOne_sizedTo0995_isRefused() public {
        address borrower = _underOneLoan();
        uint256 repay = SPOKE.getUserTotalDebt(USDC, borrower) * 3 / 10;
        uint256 slice = _stockForHealthAfterWithdraw(borrower, repay, NVDAC, 0.995e18);

        _grantProbe(borrower, NVDAC, slice);
        _fundProbe(repay);
        vm.expectRevert(IAaveSpoke.HealthFactorBelowThreshold.selector);
        probe.repayWithdrawResupply(borrower, USDC, repay, NVDAC, slice, slice / 2);
    }

    function test_loanUnderOne_withdrawWithNoRepayFirst_isRefused() public {
        address borrower = _underOneLoan();
        _grantProbe(borrower, NVDAC, 1e6);
        vm.expectRevert(IAaveSpoke.HealthFactorBelowThreshold.selector);
        probe.repayWithdrawResupply(borrower, USDC, 0, NVDAC, 1e6, 1e6);
    }

    // ---------------------------------------------------------------- supply on behalf through the Giver

    function test_giverSupplyOnBehalf_insideOneCall_putsLeftoverBackInTheLoan() public {
        address borrower = _openLoan("giver", NVDAC, 10e8, 1.5e18);
        uint256 suppliedBefore = SPOKE.getUserSuppliedAssets(NVDAC, borrower);
        IERC20 nvdac = IERC20(SPOKE.getReserve(NVDAC).underlying);

        _grantProbe(borrower, NVDAC, 1e8);
        probe.repayWithdrawResupply(borrower, USDC, 0, NVDAC, 1e8, 1e8);

        assertApproxEqAbs(SPOKE.getUserSuppliedAssets(NVDAC, borrower), suppliedBefore, 1, "supplied unchanged");
        assertEq(nvdac.balanceOf(address(probe)), 0, "caller keeps no stock");
        (bool collateral,) = SPOKE.getUserReserveStatus(NVDAC, borrower);
        assertTrue(collateral, "still collateral");
    }

    function test_giverSupplyOnBehalf_whenGiverIsNotTheBorrowersManager_isRefused() public {
        address borrower = _openLoan("noGiver", NVDAC, 10e8, 1.5e18);
        vm.startPrank(borrower);
        SPOKE.setUserPositionManager(address(TAKER), true);
        TAKER.approveWithdraw(address(SPOKE), NVDAC, address(probe), 1e8);
        vm.stopPrank();

        vm.expectRevert(IAaveSpoke.Unauthorized.selector);
        probe.repayWithdrawResupply(borrower, USDC, 0, NVDAC, 1e8, 1e8);
    }

    // ---------------------------------------------------------------- minimum debt and premium debt

    function test_repay_leavingOneUnitOfDebt_isAllowed() public {
        address borrower = _openLoan("dust", NVDAC, 10e8, 1.5e18);
        _grantProbe(borrower, NVDAC, 0);
        uint256 debt = SPOKE.getUserTotalDebt(USDC, borrower);
        _fundProbe(debt - 1);

        probe.repayWithdrawResupply(borrower, USDC, debt - 1, NVDAC, 0, 0);

        // The repay converts to drawn shares rounding down, and debt reads round up: one share is left.
        assertEq(SPOKE.getUserPosition(USDC, borrower).drawnShares, 1, "one drawn share left");
        assertEq(SPOKE.getUserTotalDebt(USDC, borrower), 2, "one share reads as 2 units (2e-6 USDC)");
        (, bool borrowing) = SPOKE.getUserReserveStatus(USDC, borrower);
        assertTrue(borrowing, "still borrowing");
    }

    function test_borrow_oneUnitOfUsdc_isAllowed() public {
        address borrower = _openLoan("tiny", NVDAC, 10e8, 0);
        vm.prank(borrower);
        SPOKE.borrow(USDC, 1, borrower);
        assertEq(SPOKE.getUserPosition(USDC, borrower).drawnShares, 1, "one drawn share");
        assertEq(SPOKE.getUserTotalDebt(USDC, borrower), 2, "debt reads round up to 2 units");
    }

    function test_giverRepay_aboveLiveDebt_repaysExactlyTheLiveDebt() public {
        address borrower = _openLoan("full", NVDAC, 10e8, 1.5e18);
        vm.warp(block.timestamp + 7 days);
        _grantProbe(borrower, NVDAC, 0);
        uint256 debt = SPOKE.getUserTotalDebt(USDC, borrower);
        _fundProbe(debt + 100e6);

        probe.repayWithdrawResupply(borrower, USDC, debt + 100e6, NVDAC, 0, 0);

        assertEq(SPOKE.getUserTotalDebt(USDC, borrower), 0, "no debt left");
        assertEq(usdc.balanceOf(address(probe)), 100e6, "only the live debt was taken");
        (, bool borrowing) = SPOKE.getUserReserveStatus(USDC, borrower);
        assertFalse(borrowing, "not borrowing");

        // The same with premium debt: SPCXc collateral, 30 days.
        address withPremium = _openLoan("fullPremium", SPCXC, 10e8, 1.5e18);
        vm.warp(block.timestamp + 30 days);
        _grantProbe(withPremium, SPCXC, 0);
        (uint256 drawn, uint256 premium) = SPOKE.getUserDebt(USDC, withPremium);
        assertGt(premium, 0, "premium debt");
        uint256 live = SPOKE.getUserTotalDebt(USDC, withPremium);
        assertEq(live, drawn + premium, "live debt = drawn + premium");
        _fundProbe(live + 100e6);

        probe.repayWithdrawResupply(withPremium, USDC, live + 100e6, SPCXC, 0, 0);

        assertEq(SPOKE.getUserTotalDebt(USDC, withPremium), 0, "no debt left, premium included");
        assertEq(usdc.balanceOf(address(probe)), 200e6, "only the live debt was taken, premium included");
        (, borrowing) = SPOKE.getUserReserveStatus(USDC, withPremium);
        assertFalse(borrowing, "not borrowing, premium case");
    }

    function test_liquidationDustThreshold_isThousandUsd_andHealthThresholdIsOne() public view {
        IAaveLiquidationLogic logic = IAaveLiquidationLogic(SPOKE.getLiquidationLogic());
        assertEq(logic.DUST_LIQUIDATION_THRESHOLD(), 1000e26, "1e26 value units = 1 USD");
        assertEq(logic.HEALTH_FACTOR_LIQUIDATION_THRESHOLD(), 1e18, "health factor 1");
    }

    function test_premiumDebt_isZeroForTheSevenStocks_becauseTheirCollateralRiskIsZero() public {
        for (uint256 r = 0; r < SPOKE.getReserveCount(); r++) {
            if (r == USDC) continue;
            assertEq(SPOKE.getReserve(r).collateralRisk, r == SPCXC ? 1000 : 0, vm.toString(r));
        }
        address borrower = _openLoan("noPremium", NVDAC, 10e8, 1.5e18);
        vm.warp(block.timestamp + 30 days);
        (uint256 drawn, uint256 premium) = SPOKE.getUserDebt(USDC, borrower);
        assertGt(drawn, 0, "drawn debt");
        assertEq(premium, 0, "no premium debt on an NVDAc-only loan");
        assertEq(SPOKE.getUserAccountData(borrower).riskPremium, 0, "risk premium 0");
    }

    function test_premiumDebt_withSpcxcCollateral_growsWithTime_isInTotalDebt_andIsRepaidFirst() public {
        address borrower = _openLoan("premium", SPCXC, 10e8, 1.5e18);
        vm.warp(block.timestamp + 30 days);

        (uint256 drawn, uint256 premium) = SPOKE.getUserDebt(USDC, borrower);
        assertGt(premium, 0, "premium debt after 30 days");
        assertEq(SPOKE.getUserTotalDebt(USDC, borrower), drawn + premium, "total = drawn + premium");
        assertEq(
            SPOKE.getUserAccountData(borrower).riskPremium,
            SPOKE.getReserve(SPCXC).collateralRisk,
            "risk premium = collateral risk of the only collateral"
        );

        _grantProbe(borrower, SPCXC, 0);
        _fundProbe(premium / 2);
        probe.repayWithdrawResupply(borrower, USDC, premium / 2, SPCXC, 0, 0);

        (uint256 drawnAfter, uint256 premiumAfter) = SPOKE.getUserDebt(USDC, borrower);
        assertEq(drawnAfter, drawn, "drawn debt untouched");
        assertApproxEqAbs(premiumAfter, premium - premium / 2, 1, "premium paid first");
    }

    // ---------------------------------------------------------------- collateral factors (dynamic reserve config)

    function test_healthFactor_fromSpokeReads_matchesAccountData() public {
        address borrower = makeAddr("twoStocks");
        _standIn(AAPLC);
        _standIn(NVDAC);
        _supplyAsCollateral(borrower, AAPLC, 1e8);
        _supplyAsCollateral(borrower, NVDAC, 1e8);
        _standIn(SPCXC);
        _supplyAsCollateral(borrower, SPCXC, 10e8);
        _borrowToHealth(borrower, 1.3e18);
        vm.warp(block.timestamp + 7 days);
        assertGt(SPOKE.getUserPremiumDebtRay(USDC, borrower), 0, "premium debt is in the sum");

        assertEq(_healthFactorFromReads(borrower), SPOKE.getUserAccountData(borrower).healthFactor);
    }

    function test_withdraw_movesUserToReserveLatestCollateralFactor() public {
        address borrower = _openLoan("refresh", NVDAC, 10e8, 1.5e18);
        uint32 userKey = SPOKE.getUserPosition(NVDAC, borrower).dynamicConfigKey;
        IAaveSpoke.DynamicReserveConfig memory cfg = SPOKE.getDynamicReserveConfig(NVDAC, userKey);
        uint256 hfBefore = SPOKE.getUserAccountData(borrower).healthFactor;

        // Governance stand-in: the access manager lets this test add a config with a lower collateral factor.
        vm.mockCall(
            SPOKE.authority(), abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector), abi.encode(true, 0)
        );
        cfg.collateralFactor -= 1000;
        uint32 newKey = SPOKE.addDynamicReserveConfig(NVDAC, cfg);

        assertEq(SPOKE.getUserPosition(NVDAC, borrower).dynamicConfigKey, userKey, "user keeps the old key");
        assertEq(SPOKE.getUserAccountData(borrower).healthFactor, hfBefore, "health factor still uses the old factor");

        _grantProbe(borrower, NVDAC, 1e6);
        probe.repayWithdrawResupply(borrower, USDC, 0, NVDAC, 1e6, 1e6);

        assertEq(SPOKE.getUserPosition(NVDAC, borrower).dynamicConfigKey, newKey, "withdraw moved the user");
        assertEq(_healthFactorFromReads(borrower), SPOKE.getUserAccountData(borrower).healthFactor);
        assertLt(SPOKE.getUserAccountData(borrower).healthFactor, hfBefore * 9 / 10, "lower factor now applies");
    }

    function test_withdraw_healthCheckUsesReserveLatestCollateralFactor() public {
        address borrower = _openLoan("refreshCheck", NVDAC, 10e8, 1.05e18);
        uint32 userKey = SPOKE.getUserPosition(NVDAC, borrower).dynamicConfigKey;
        IAaveSpoke.DynamicReserveConfig memory cfg = SPOKE.getDynamicReserveConfig(NVDAC, userKey);
        vm.mockCall(
            SPOKE.authority(), abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector), abi.encode(true, 0)
        );
        cfg.collateralFactor -= 1000;
        SPOKE.addDynamicReserveConfig(NVDAC, cfg);
        // With the user's own (old) factor the loan is still at 1.05.
        assertGt(SPOKE.getUserAccountData(borrower).healthFactor, 1.04e18, "old factor: about 1.05");

        // A tiny withdraw is refused: the check runs with the new, lower factor.
        _grantProbe(borrower, NVDAC, 1e6);
        vm.expectRevert(IAaveSpoke.HealthFactorBelowThreshold.selector);
        probe.repayWithdrawResupply(borrower, USDC, 0, NVDAC, 1e6, 0);
    }

    function test_collateralFactorsAtKeyZero_andNoStockReservePausedOrFrozen() public view {
        uint16[9] memory factors = [7800, 7300, 7600, 6500, 7900, 7000, 6500, 0, 5500];
        for (uint256 r = 0; r < SPOKE.getReserveCount(); r++) {
            string memory label = vm.toString(r);
            assertEq(SPOKE.getReserve(r).dynamicConfigKey, 0, string.concat("latest key 0, reserve ", label));
            IAaveSpoke.DynamicReserveConfig memory cfg = SPOKE.getDynamicReserveConfig(r, 0);
            assertEq(cfg.collateralFactor, factors[r], string.concat("collateral factor, reserve ", label));
            IAaveSpoke.ReserveConfig memory config = SPOKE.getReserveConfig(r);
            assertFalse(config.paused, string.concat("not paused, reserve ", label));
            assertFalse(config.frozen, string.concat("not frozen, reserve ", label));
        }
    }

    // ---------------------------------------------------------------- the other 7 stock tokens

    function test_everyStockReserve_isANativeTokenLikeNvdac_andRunsTheMoneyPathWithAStandIn() public {
        bytes memory nativeCode = SPOKE.getReserve(NVDAC).underlying.code;
        assertEq(nativeCode, hex"ef", "NVDAc runs natively");
        address hub = SPOKE.getReserve(NVDAC).hub;
        for (uint256 r = 0; r < SPOKE.getReserveCount(); r++) {
            if (r == USDC) continue;
            IAaveSpoke.Reserve memory reserve = SPOKE.getReserve(r);
            string memory label = vm.toString(r);
            assertEq(reserve.underlying.code, nativeCode, string.concat("same token kind, reserve ", label));
            assertEq(reserve.decimals, 8, string.concat("8 decimals, reserve ", label));
            assertEq(reserve.hub, hub, string.concat("same hub, reserve ", label));

            address borrower = _openLoan(string.concat("stock", label), r, 1e8, 1.5e18);
            _grantProbe(borrower, r, 1e7);
            uint256 suppliedBefore = SPOKE.getUserSuppliedAssets(r, borrower);
            probe.repayWithdrawResupply(borrower, USDC, 0, r, 1e7, 1e7);
            assertApproxEqAbs(
                SPOKE.getUserSuppliedAssets(r, borrower),
                suppliedBefore,
                1,
                string.concat("round trip, reserve ", label)
            );
        }
    }

    /// The stock tokens' transfer policy lives in a native PolicyRegistry, so the fork cannot run it either.
    function test_policyRegistry_isNative_soTheForkCannotRunTheTransferPolicy() public view {
        assertEq(POLICY_REGISTRY.code, hex"ef");
    }

    // ---------------------------------------------------------------- helpers

    /// Puts the plain stand-in token at the stock's address (the native token cannot run on Anvil) and gives the
    /// hub a balance, because the hub checks its token balance against its own books.
    function _standIn(uint256 reserveId) internal {
        IAaveSpoke.Reserve memory reserve = SPOKE.getReserve(reserveId);
        if (reserve.underlying.code.length > 1) return;
        vm.etch(reserve.underlying, address(new StandInStockToken()).code);
        StandInStockToken(reserve.underlying).mint(reserve.hub, 1e18);
    }

    function _supplyAsCollateral(address borrower, uint256 reserveId, uint256 amount) internal {
        StandInStockToken token = StandInStockToken(SPOKE.getReserve(reserveId).underlying);
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(address(SPOKE), amount);
        SPOKE.supply(reserveId, amount, borrower);
        SPOKE.setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }

    /// Borrows USDC until the health factor is `targetHf`; health factor x debt is fixed for a given collateral.
    function _borrowToHealth(address borrower, uint256 targetHf) internal {
        vm.startPrank(borrower);
        SPOKE.borrow(USDC, 1e6, borrower);
        uint256 k = SPOKE.getUserAccountData(borrower).healthFactor * 1e6;
        SPOKE.borrow(USDC, k / targetHf - 1e6, borrower);
        vm.stopPrank();
    }

    /// A loan with one stock as collateral; `targetHf` 0 means no borrow.
    function _openLoan(string memory name, uint256 stockReserve, uint256 amount, uint256 targetHf)
        internal
        returns (address borrower)
    {
        borrower = makeAddr(name);
        _standIn(stockReserve);
        _supplyAsCollateral(borrower, stockReserve, amount);
        if (targetHf > 0) _borrowToHealth(borrower, targetHf);
    }

    /// NVDAc loan at health factor 1.10, then the NVDAc price falls so the health factor is about 0.97.
    function _underOneLoan() internal returns (address borrower) {
        borrower = _openLoan("underOne", NVDAC, 10e8, 1.1e18);
        uint256 price = oracle.getReservePrice(NVDAC);
        vm.mockCall(address(oracle), abi.encodeCall(IAaveOracle.getReservePrice, (NVDAC)), abi.encode(price * 97 / 110));
        uint256 hf = SPOKE.getUserAccountData(borrower).healthFactor;
        assertLt(hf, 1e18, "staged under 1");
        assertGt(hf, 0.95e18, "staged near 0.97");
    }

    /// The borrower approves the Giver and the Taker as position managers and lets the probe withdraw `allowance`.
    function _grantProbe(address borrower, uint256 stockReserve, uint256 allowance) internal {
        vm.startPrank(borrower);
        SPOKE.setUserPositionManager(address(GIVER), true);
        SPOKE.setUserPositionManager(address(TAKER), true);
        TAKER.approveWithdraw(address(SPOKE), stockReserve, address(probe), allowance);
        vm.stopPrank();
    }

    /// USDC for the probe's repay, from Morpho Blue's balance (stands in for the flash loan).
    function _fundProbe(uint256 amount) internal {
        vm.prank(MORPHO);
        assertTrue(usdc.transfer(address(probe), amount), "USDC funding");
    }

    /// Value units as the spoke counts them: amount x price x 10^(18 - decimals); 1e26 is 1 USD.
    function _value(uint256 reserveId, uint256 amount) internal view returns (uint256) {
        return amount * oracle.getReservePrice(reserveId) * 10 ** (18 - SPOKE.getReserve(reserveId).decimals);
    }

    /// Health factor rebuilt from per-reserve spoke reads: collateral weighted by the user's own collateral
    /// factor (getUserPosition.dynamicConfigKey -> getDynamicReserveConfig) over drawn plus premium debt.
    function _healthFactorFromReads(address borrower) internal view returns (uint256) {
        uint256 weightedBps;
        uint256 debtValueRay;
        for (uint256 r = 0; r < SPOKE.getReserveCount(); r++) {
            (bool collateral, bool borrowing) = SPOKE.getUserReserveStatus(r, borrower);
            IAaveSpoke.UserPosition memory pos = SPOKE.getUserPosition(r, borrower);
            if (collateral) {
                uint256 cf = SPOKE.getDynamicReserveConfig(r, pos.dynamicConfigKey).collateralFactor;
                weightedBps += cf * _value(r, SPOKE.getUserSuppliedAssets(r, borrower));
            }
            if (borrowing) {
                IAaveSpoke.Reserve memory reserve = SPOKE.getReserve(r);
                uint256 debtRay = uint256(pos.drawnShares) * IAaveHub(reserve.hub).getAssetDrawnIndex(reserve.assetId)
                    + SPOKE.getUserPremiumDebtRay(r, borrower);
                debtValueRay += _value(r, debtRay);
            }
        }
        return weightedBps * 1e14 * 1e27 / debtValueRay;
    }

    /// Stock to withdraw, after repaying `repay` USDC, so the health factor right after the withdraw is `hfAfter`.
    function _stockForHealthAfterWithdraw(address borrower, uint256 repay, uint256 stockReserve, uint256 hfAfter)
        internal
        view
        returns (uint256)
    {
        IAaveSpoke.UserAccountData memory data = SPOKE.getUserAccountData(borrower);
        uint256 weightedWad = data.healthFactor * data.totalDebtValueRay / 1e27;
        uint256 debtAfterRay = data.totalDebtValueRay - _value(USDC, repay) * 1e27;
        uint256 removeWad = weightedWad - hfAfter * debtAfterRay / 1e27;
        uint32 key = SPOKE.getUserPosition(stockReserve, borrower).dynamicConfigKey;
        uint256 cf = SPOKE.getDynamicReserveConfig(stockReserve, key).collateralFactor;
        return removeWad / (_value(stockReserve, 1) * cf * 1e14);
    }
}
