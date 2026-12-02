// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {FloorFork} from "./FloorFork.sol";
import {IPoolPrice} from "./PoolMover.sol";

interface IChargedFeePool {
    /// Not declared view on these pools: it asks the factory's dynamic swap fee module (FORK_FACTS.md, Pools).
    function fee() external returns (uint24);
    function liquidity() external view returns (uint128);
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// The effective band is the band ceiling less the pool's live fee: the room the sale has for price impact. The
/// floor stays at 2.5% under the reference, so the fee and the impact together never take more than 2.5% of the
/// market value; a fee at or above the ceiling refuses protect before anything moves.
contract TutelaGuardBandForkTest is FloorFork {
    /// The fee module call inside `pool.fee()` (selector read from a trace on the fork). The swap asks the module
    /// through another call, so a mock of this one changes only what `fee()` reports.
    address constant FEE_MODULE = 0xC0ed888AfE87ed1AcF01D9f19bB850159e3ce434;
    bytes4 constant MODULE_FEE_READ = 0x729d2b6c;
    /// Every pool's base fee (FORK_FACTS.md, Charged fee): the fee once the tick sits at its 120 s mean.
    uint24 constant BASE_FEE_PPM = 158;

    /// `fee()` per reserve id at the pinned block (FORK_FACTS.md, Charged fee and maximum fee).
    function _pinnedFeePpm(uint256 stock) internal pure returns (uint256) {
        if (stock == 0) return 216; // AAPLc
        if (stock == 1) return 326; // AMZNc
        if (stock == 2) return 336; // GOOGLc
        if (stock == 3) return 295; // METAc
        if (stock == 4) return 413; // MSFTc
        if (stock == 5) return 278; // NVDAc
        if (stock == 6) return 281; // TSLAc
        return 427; // SPCXc
    }

    // ---------------------------------------------------------------- R45, R58: the band follows the live fee

    /// On all 8 stocks the band is 2.5% (250 bps = 25,000 ppm) less the pool's fee: at the pinned block's fee, and
    /// at the base fee once the tick sits at its 120 s mean. The floor stays at 2.5% under the reference either way.
    function test_effectiveBand_isTheCeilingLessTheLiveFee_onAllEightStocks() public {
        assertEq(guard.BAND_CEILING_BPS(), 250, "ceiling 2.5%");
        uint256[8] memory stocks = [uint256(0), 1, 2, 3, 4, 5, 6, 8];
        for (uint256 i; i < stocks.length; i++) {
            uint256 snapshot = vm.snapshotState();
            uint256 stock = stocks[i];
            _guardedLoanUnderTrigger(stock);
            assertEq(guard.effectiveBand(stock), 25_000 - _pinnedFeePpm(stock), "pinned: the ceiling less the fee");
            TutelaGuard.Plan memory pinned = guard.previewProtect(borrower, false, type(uint256).max);
            assertEq(pinned.floorPrice, _floorAt(pinned, CEILING_PPM), "floor 2.5% under the reference");

            vm.warp(block.timestamp + 200);
            vm.roll(block.number + 100);
            assertEq(IChargedFeePool(guard.pool(stock)).fee(), BASE_FEE_PPM, "the pool charges its base fee");
            assertEq(guard.effectiveBand(stock), 25_000 - BASE_FEE_PPM, "calm: the ceiling less the base fee");
            TutelaGuard.Plan memory calm = guard.previewProtect(borrower, false, type(uint256).max);
            assertEq(calm.floorPrice, _floorAt(calm, CEILING_PPM), "floor still 2.5% under the reference");
            vm.prank(keeper);
            guard.protect(borrower, false, type(uint256).max);
            vm.revertToState(snapshot);
            vm.clearMockedCalls();
        }
    }

    /// For any fee the module can report (0 to its 5% cap): under the ceiling the band is the ceiling less the fee
    /// and the floor does not move; at or above it, previewProtect and effectiveBand refuse with the fee.
    /// forge-config: default.fuzz.runs = 64
    function testFuzz_band_followsTheFee_andRefusesAtTheCeiling(uint24 feePpm) public {
        feePpm = uint24(bound(feePpm, 0, 50_000));
        _guardedLoanUnderTrigger(NVDAC);
        uint256 floorBefore = guard.previewProtect(borrower, false, type(uint256).max).floorPrice;
        vm.mockCall(FEE_MODULE, abi.encodePacked(MODULE_FEE_READ), abi.encode(feePpm));
        uint256 reported = IChargedFeePool(guard.pool(NVDAC)).fee();
        // The pool reports the module's fee as it is, except 0, for which it reports its own default.
        if (feePpm != 0) assertEq(reported, feePpm, "the pool reports the module's fee");
        if (reported >= 25_000) {
            bytes memory refusal = abi.encodeWithSelector(TutelaGuard.FeeAtCeiling.selector, NVDAC, reported);
            vm.expectRevert(refusal);
            guard.effectiveBand(NVDAC);
            vm.expectRevert(refusal);
            guard.previewProtect(borrower, false, type(uint256).max);
        } else {
            assertEq(guard.effectiveBand(NVDAC), 25_000 - reported, "the ceiling less the fee");
            assertEq(guard.previewProtect(borrower, false, type(uint256).max).floorPrice, floorBefore, "the fee does not move the floor");
        }
    }

    /// The edge of the refusal: a fee one ppm under the ceiling leaves a band of 1 ppm; at the ceiling it refuses.
    function test_feeOneUnderTheCeiling_leavesOnePpm_andAtTheCeiling_refuses() public {
        _guardedLoanUnderTrigger(NVDAC);
        vm.mockCall(FEE_MODULE, abi.encodePacked(MODULE_FEE_READ), abi.encode(uint24(24_999)));
        assertEq(guard.effectiveBand(NVDAC), 1, "1 ppm left");
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.mockCall(FEE_MODULE, abi.encodePacked(MODULE_FEE_READ), abi.encode(uint24(25_000)));
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.FeeAtCeiling.selector, NVDAC, 25_000));
        guard.previewProtect(borrower, false, type(uint256).max);
    }

    /// A real fee spike: the pool jumps 16% up; 61 s later the TWAP has caught up but the fee module's 120 s mean
    /// has not, so the pool charges over 4%. Protect and previewProtect refuse with the fee before anything moves.
    /// Once the 120 s mean catches up the fee falls and protect sells.
    function test_feeSpikeAboveTheCeiling_refusesBeforeAnythingMoves_andSellsOnceTheFeeFalls() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 116 / 100));
        vm.warp(block.timestamp + 61);
        vm.roll(block.number + 31);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);

        uint256 fee = IChargedFeePool(guard.pool(NVDAC)).fee();
        assertGt(fee, 40_000, "the pool charges over 4%");
        bytes memory refusal = abi.encodeWithSelector(TutelaGuard.FeeAtCeiling.selector, NVDAC, fee);
        vm.expectRevert(refusal);
        guard.previewProtect(borrower, false, type(uint256).max);
        vm.expectRevert(refusal);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "stock unchanged");

        vm.warp(block.timestamp + 120);
        vm.roll(block.number + 60);
        assertEq(IChargedFeePool(guard.pool(NVDAC)).fee(), BASE_FEE_PPM, "the fee is back at its base");
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        assertLt(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "sells once the fee falls");
    }

    /// A real fee rise leaves the floor where it is: the pool's fee goes from its pinned 278 ppm to over 1% after a
    /// 3% push up two blocks earlier, with the oracle and the TWAP (held by mocks of the oracle and the pool's
    /// history) unchanged. Only the effective band narrows; the floor, the slice and the repay stay the same.
    function test_feeRise_movesOnlyTheEffectiveBand_notTheFloor() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        TutelaGuard.Plan memory before = guard.previewProtect(borrower, false, type(uint256).max);
        uint256 bandBefore = guard.effectiveBand(NVDAC);
        assertEq(bandBefore, 25_000 - 278, "pinned band");
        address pool = guard.pool(NVDAC);
        uint32[] memory window = new uint32[](2);
        window[0] = 60;
        (bool ok, bytes memory history) = pool.call(abi.encodeWithSignature("observe(uint32[])", window));
        assertTrue(ok, "history read");

        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 103 / 100));
        vm.warp(block.timestamp + 4);
        vm.roll(block.number + 2);
        vm.mockCall(pool, abi.encodeWithSignature("observe(uint32[])", window), history);
        uint256 fee = IChargedFeePool(pool).fee();
        assertGt(fee, 10_000, "the fee rose over 1%");

        TutelaGuard.Plan memory risen = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(guard.effectiveBand(NVDAC), 25_000 - fee, "the band narrowed by the fee");
        assertLt(guard.effectiveBand(NVDAC), bandBefore, "narrower than before");
        assertEq(risen.twapPrice, before.twapPrice, "TWAP held");
        assertEq(risen.oraclePrice, before.oraclePrice, "oracle held");
        assertEq(risen.floorPrice, before.floorPrice, "the floor did not move");
        assertEq(risen.slice, before.slice, "the slice did not move");
        assertEq(risen.repay, before.repay, "the repay did not move");
    }

    // ---------------------------------------------------------------- the realised price from the receipt

    /// The receipt's own fields prove the sale price: usdcReceived (USDC, 6 decimals) over stockSold (stock, 8
    /// decimals), scaled to the floorPrice unit (USDC per whole stock, 18 decimals) and rounded down, is at or above
    /// floorPrice. Each field checked has its own value, so a swap of two fields would fail.
    function test_receipt_realisedPriceFromItsOwnFields_isAtOrAboveTheFloor() public {
        // A 50 USDC repay: fee 0.05 and tip 0.10 USDC (the minimum tip) differ.
        _guardedNvdacBesideFallingAaplc(50e6);
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        uint256[12] memory f = _receiptFields();
        (uint256 repay, uint256 withdrawn, uint256 sold, uint256 resupplied) = (f[0], f[1], f[2], f[3]);
        (uint256 usdcReceived, uint256 oraclePrice, uint256 twapPrice, uint256 floorPrice) = (f[4], f[5], f[6], f[7]);
        (uint256 fee, uint256 tip) = (f[8], f[9]);

        assertEq(repay, 50e6, "repay: the cap");
        assertEq(fee, 0.05e6, "fee: 0.1% of 50 USDC");
        assertEq(tip, 0.1e6, "tip: the 0.10 USDC minimum");
        assertEq(usdcReceived, 50.15e6, "USDC received = repay + fee + tip");
        assertEq(withdrawn, sold + resupplied, "withdrawn = sold + resupplied");
        assertGt(resupplied, 0, "some stock went back");
        assertGt(twapPrice, oraclePrice, "TWAP above the fallen oracle");
        assertEq(floorPrice, Math.mulDiv(twapPrice, 975, 1000, Math.Rounding.Ceil), "floor = reference x 0.975");

        // USDC per whole stock, 18 decimals: (usdcReceived / 1e6) / (sold / 1e8) x 1e18, rounded down.
        uint256 realised = Math.mulDiv(usdcReceived, 1e8 * 1e18, sold * 1e6);
        assertGe(realised, floorPrice, "realised price at or above the floor");
        assertLt(realised, twapPrice, "and under the reference: fee and impact paid");
    }

    // ---------------------------------------------------------------- the fee read is a staticcall

    /// previewProtect reads the pool's fee inside a static context: the whole call runs under STATICCALL at the
    /// pinned block, reads `fee()` on the pool, and returns the same plan as a plain call.
    function test_previewProtect_readsTheFeeUnderStaticcall_atThePinnedBlock() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        vm.expectCall(guard.pool(NVDAC), abi.encodeWithSignature("fee()"));
        (bool ok, bytes memory result) =
            address(guard).staticcall(abi.encodeCall(TutelaGuard.previewProtect, (borrower, false, type(uint256).max)));
        assertTrue(ok, "previewProtect runs under staticcall");
        TutelaGuard.Plan memory viaStatic = abi.decode(result, (TutelaGuard.Plan));
        TutelaGuard.Plan memory plain = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(keccak256(abi.encode(viaStatic)), keccak256(abi.encode(plain)), "same plan");
        (ok, result) = address(guard).staticcall(abi.encodeCall(TutelaGuard.effectiveBand, (NVDAC)));
        assertTrue(ok, "effectiveBand runs under staticcall");
        assertEq(abi.decode(result, (uint256)), 25_000 - 278, "the ceiling less NVDAc's pinned fee");
    }

    // ---------------------------------------------------------------- the fee read against the fee charged

    /// One large sale through protect: a 45,000 USDC repay on AAPLc, the pool whose current liquidity range holds
    /// the largest sale at the pinned block (a 50,000 USDC sale stays inside it, 100,000 does not). The fee the
    /// swap charged, measured from the pool's price move, is the fee the guard read before the swap.
    function test_largeSale_feeChargedIsTheFeeTheGuardRead() public {
        guard = _deployGuard(_caps(45_000e6));
        _supply(NVDAC, 2_000e8);
        _supply(AAPLC, 1_000e8);
        _borrowTo(1.5e18);
        _setup(AAPLC, type(uint256).max);
        _priceFallsTo(NVDAC, 1.05e18);
        IChargedFeePool pool = IChargedFeePool(guard.pool(AAPLC));
        uint256 feeRead = 25_000 - guard.effectiveBand(AAPLC);
        assertEq(feeRead, 216, "AAPLc's pinned fee");
        (uint160 sqrtBefore,,,,,) = IPoolPrice(address(pool)).slot0();
        uint128 liquidity = pool.liquidity();

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();

        assertGt(usdcReceived, 45_000e6, "a 45,000 USDC repay and more");
        (uint160 sqrtAfter,,,,,) = IPoolPrice(address(pool)).slot0();
        assertEq(pool.liquidity(), liquidity, "the sale stayed in one liquidity range");
        // Stock (token1) owed for the price move alone, before the fee.
        uint256 netIn = Math.mulDiv(liquidity, sqrtAfter - sqrtBefore, 1 << 96, Math.Rounding.Ceil);
        uint256 feeCharged = stockSold - netIn;
        assertApproxEqAbs(feeCharged, Math.mulDiv(netIn, feeRead, 1e6 - feeRead, Math.Rounding.Ceil), 1, "fee");
    }

    // ---------------------------------------------------------------- the 2.5% bound on the real sale

    /// The pool rose 6% a minute ago, so its fee is about 1.8% and the band leaves about 0.7% for impact. A sale
    /// whose impact passes that would sell more than 2.5% under the market: the pool asks for more stock than the
    /// floor allows and protect reverts. A smaller sale fits, and its price, fee and impact together, is at most
    /// 2.5% under the reference.
    function test_feeAndImpactTogether_neverPassTwoAndAHalfPercent_onTheRealSale() public {
        uint256 snapshot = vm.snapshotState();
        _bigNvdacLoanAfterARise(200_000e6);
        uint256 fee = IChargedFeePool(guard.pool(NVDAC)).fee();
        assertGt(fee, 15_000, "fee over 1.5%");
        assertLt(fee, 22_000, "fee under 2.2%");
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(plan.repay, 200_000e6, "the cap sets the repay");
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);

        vm.revertToState(snapshot);
        _bigNvdacLoanAfterARise(20_000e6);
        plan = guard.previewProtect(borrower, false, type(uint256).max);
        assertEq(plan.repay, 20_000e6, "the smaller cap sets the repay");
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();
        uint256 referencePrice = Math.max(plan.oraclePrice, plan.twapPrice);
        uint256 salePrice = usdcReceived * 1e8 * 1e18 / (stockSold * 1e6);
        assertGe(salePrice * PPM, referencePrice * (PPM - CEILING_PPM), "at most 2.5% under the reference, all in");
    }

    // ---------------------------------------------------------------- helpers

    /// The data fields of the one Receipt in the recorded logs, in event order (repay ... healthFactorAfter).
    function _receiptFields() internal returns (uint256[12] memory f) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            f = abi.decode(logs[i].data, (uint256[12]));
        }
        assertEq(found, 1, "one receipt");
    }

    /// As `_guardedNvdacBesideFallingAaplc`, with `nvdac` stock units and a slice cap of `cap`.
    function _guardedNvdacBesideFallingAaplcWith(uint256 nvdac, uint256 cap) internal {
        guard = _deployGuard(_caps(cap));
        _supply(AAPLC, 1_000e8);
        _supply(NVDAC, nvdac);
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.05e18);
    }

    /// An 8,000 NVDAc loan (about $1.4 million) with the slice cap at `cap`, after the pool rose
    /// 6% a minute ago (the TWAP has caught up, the fee has not), then the NVDAc oracle falls to health factor 1.02
    /// with a trigger of 1.35, so the repay to target is above either cap.
    function _bigNvdacLoanAfterARise(uint256 cap) internal {
        vm.clearMockedCalls();
        guard = _deployGuard(_caps(cap));
        _openLoan(NVDAC, 8_000e8, 1.5e18);
        _setup(NVDAC, type(uint256).max);
        vm.prank(borrower);
        guard.setRule(1.35e18, 1.6e18);
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * 106 / 100));
        vm.warp(block.timestamp + 61);
        vm.roll(block.number + 31);
        _priceFallsTo(NVDAC, 1.02e18);
    }
}
