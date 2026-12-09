// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../../src/TutelaGuard.sol";
import {ISpokeOracle} from "../../src/AaveV4Money.sol";
import {FloorFork} from "../FloorFork.sol";
import {ExactOutputSeller, ICLPool as ISellerPool} from "./PoolFork.sol";
import {IPoolPrice} from "../PoolMover.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {DeployMainnet} from "../../script/DeployMainnet.s.sol";

/// The slice cap to deploy, per stock, measured on a fork of the deploy block (run at the block in config/tutela.json;
/// for a deploy, set it to the latest block in a local copy of that file only, see FORK_FACTS.md, Deploy caps).
///
/// For each stock: the pool is moved to the Aave oracle price and left 150 s, so the TWAP and the fee settle there. A
/// loan of that stock (about $1.6M of collateral at health factor 1.02, rule 1.35 / 1.60) is guarded by a real guard
/// with no binding cap. Then a binary search finds the largest repay whose protect goes through, with the band at the
/// fee of that moment: above it the sale is refused (Oversell, FeeAtCeiling or another revert, logged). The deploy cap
/// is that largest repay rounded down to whole thousands of USDC. Logged per stock: the largest repay that fills, the
/// first refused size and its error, the pool's USDC side, the cap, and at the cap the sale's cost against the oracle
/// (oracle value of the stock sold less the USDC received, over that value), the protect's execution gas, and whether a
/// second slice at the cap fills 120 s after the first, with the oracle at the pool's new price.
/// (Stand-in: the stock token at its address is the fork stand-in.)
interface IPoolLiquidity {
    function liquidity() external view returns (uint128);
}

interface IFeeConfig {
    function dynamicFeeConfig(address pool) external view returns (uint24 baseFee, uint24 feeCap, uint64 scalingFactor);
    function customFee(address pool) external view returns (uint24);
    function setCustomFee(address pool, uint24 fee) external;
}

interface IPoolFactoryOf {
    function factory() external view returns (address);
}

interface ISwapFeeManagerOf {
    function swapFeeManager() external view returns (address);
}

contract DeployCapsForkTest is FloorFork {
    /// The search stops when the gap between a size that fills and one that is refused is at most this.
    uint256 constant STEP = 100e6;
    uint256 constant ROUND = 1_000e6;

    struct Measured {
        uint256 fills;
        uint256 refused;
        bytes4 refusal;
        uint256 poolUsdc;
        uint256 cap;
        uint256 costPpm;
        uint256 gas;
        bool secondFills;
        bytes4 secondRefusal;
    }

    function test_deployCap_aaplc() public {
        _measure(0, "AAPLc");
    }

    function test_deployCap_amznc() public {
        _measure(1, "AMZNc");
    }

    function test_deployCap_googlc() public {
        _measure(2, "GOOGLc");
    }

    function test_deployCap_metac() public {
        _measure(3, "METAc");
    }

    function test_deployCap_msftc() public {
        _measure(4, "MSFTc");
    }

    function test_deployCap_nvdac() public {
        _measure(5, "NVDAc");
    }

    function test_deployCap_tslac() public {
        _measure(6, "TSLAc");
    }

    function test_deployCap_spcxc() public {
        _measure(8, "SPCXc");
    }

    // ------------------------------------------------------------------ the keeper's cut path under the push

    /// The keeper's cut shares, in the order it tries them (backend/internal/keeper/keeper.go, CutPercents).
    uint256[3] internal KEEPER_CUT_PERCENTS = [uint256(75), 70, 80];

    /// When the deployed cap does not fill (the pool 1% under the oracle, as in the margin case), the keeper's size path
    /// (keeper.go, size) still lands a protect: the uncut repay first; on Oversell or SaleShort the largest passing size
    /// among half, a quarter, ... of it (not under the minimum repay); then 75%, 70%, 80% of that size, the first that
    /// passes. This mirrors that path step by step with the same calls (protect on a copy of the state, as the keeper's
    /// simulation), then sends the chosen size and checks the health factor rose.
    function test_keeperCutPath_aaplc() public {
        _keeperCutPath(0, "AAPLc");
    }

    function test_keeperCutPath_amznc() public {
        _keeperCutPath(1, "AMZNc");
    }

    function test_keeperCutPath_googlc() public {
        _keeperCutPath(2, "GOOGLc");
    }

    function test_keeperCutPath_metac() public {
        _keeperCutPath(3, "METAc");
    }

    function test_keeperCutPath_msftc() public {
        _keeperCutPath(4, "MSFTc");
    }

    function test_keeperCutPath_nvdac() public {
        _keeperCutPath(5, "NVDAc");
    }

    function test_keeperCutPath_tslac() public {
        _keeperCutPath(6, "TSLAc");
    }

    function test_keeperCutPath_spcxc() public {
        _keeperCutPath(8, "SPCXc");
    }

    function _keeperCutPath(uint256 stock, string memory name) internal {
        uint256 cap = new DeployMainnet().sliceCaps()[stock];
        _guardedLoanAtTheOracle(stock);
        _pushOnePercentUnder(stock);
        console.log(name);
        console.log("  deployed cap", cap);
        console.log("  pool fee after the push, ppm", _pool(stock).fee());
        console.log("  band left, ppm (2.5% less the pool fee)", guard.effectiveBand(stock));

        uint256 send = _keeperSize(cap);

        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        (uint256 costPpm,) = _protectAtTheCap(stock, send);
        console.log("  sale cost vs oracle, ppm (under the 25,000 band)", costPpm);
        vm.prank(keeper);
        guard.protect(borrower, false, send);
        uint256 hfAfter = LOAN.getUserAccountData(borrower).healthFactor;
        console.log("  health factor before / after", hfBefore, hfAfter);
        assertGt(hfAfter, hfBefore, "the protect raised the health factor");
    }

    /// The keeper's size path (keeper.go, size), step by step with the same calls, on copies of the state: the uncut
    /// repay; on Oversell or SaleShort the largest passing size among half, a quarter, ... of it (not under the minimum
    /// repay); then 75%, 70%, 80% of that size (those not under the minimum repay; the largest size itself when none is),
    /// the first that passes. Fails if no size fills, or if a refusal on the way is not a size cause.
    /// scripts/keeper-mirror.test.sh fails when this and keeper.go differ: a change of one needs the same change in both.
    function _keeperSize(uint256 cap) internal returns (uint256 send) {
        uint256 uncut = guard.previewProtect(borrower, false, cap).repay;
        (bool ok, bytes4 refusal) = _tryProtect(uncut);
        console.log("  uncut repay", uncut);
        console.logBytes4(refusal);
        uint256 tries = 1; // simulated calls (eth_call in the keeper): a refused size costs no gas
        if (ok) {
            send = uncut;
        } else {
            assertTrue(_isSizeCause(refusal), "the uncut refusal is a size cause");
            uint256 largest;
            for (uint256 size = uncut / 2; size >= guard.MIN_REPAY(); size /= 2) {
                (bool passes, bytes4 why) = _tryProtect(size);
                ++tries;
                if (passes) {
                    largest = size;
                    break;
                }
                assertTrue(_isSizeCause(why), "each smaller refusal is a size cause");
            }
            assertGt(largest, 0, "a passing size exists above the minimum repay");
            console.log("  largest passing size among the halvings", largest);
            bool anyCandidate;
            for (uint256 i; i < KEEPER_CUT_PERCENTS.length && send == 0; ++i) {
                uint256 c = largest * KEEPER_CUT_PERCENTS[i] / 100;
                if (c < guard.MIN_REPAY()) continue;
                anyCandidate = true;
                (bool passes,) = _tryProtect(c);
                ++tries;
                if (passes) send = c;
            }
            // No cut share reaches the minimum repay: the keeper tries the largest passing size itself.
            if (!anyCandidate) {
                (bool passes,) = _tryProtect(largest);
                ++tries;
                if (passes) send = largest;
            }
        }
        assertGt(send, 0, "the keeper finds a size that fills");
        console.log("  uncut fills", ok);
        console.log("  size the keeper sends", send);
        console.log("  share of the deployed cap, ppm", send * 1e6 / cap);
        console.log("  simulated tries", tries);
    }

    function _isSizeCause(bytes4 refusal) internal pure returns (bool) {
        return refusal == TutelaGuard.Oversell.selector || refusal == TutelaGuard.SaleShort.selector;
    }

    /// A sale just before takes USDC out of the pool: its price 1% under the oracle, in the next block (the 60 s TWAP
    /// still at the oracle; the fee module's 120 s mean tick not moved, so the pool fee carries the push in full).
    function _pushOnePercentUnder(uint256 stock) internal {
        mover.moveTo(_pool(stock), _sqrtPriceFor(_spot(stock) * 99 / 100));
        vm.warp(block.timestamp + 2);
        vm.roll(block.number + 1);
    }

    // ------------------------------------------------------------------ the pool fee in a crash

    /// Aerodrome's dynamic swap fee module. A mock of its fee read changes only what the guard reads, not the fee a sale
    /// pays (measured: mocked 20,000 ppm, paid 158), so the fee is set through the module's own custom fee instead.
    address constant FEE_MODULE_ADDRESS = 0xC0ed888AfE87ed1AcF01D9f19bB850159e3ce434;
    uint256 constant FEE_STEP = 100; // ppm

    /// Fees spike in a crash. With the pool at the oracle price, the pool fee set by the fee module's custom fee: at the
    /// module's own maximum for the pool the guard refuses by design when that maximum is at or above its 2.5% ceiling
    /// (FeeAtCeiling); the test logs the result at the highest fee the guard accepts (24,999 ppm) and the highest pool
    /// fee (to 100 ppm) at which the deployed cap still fills.
    function test_deployedCapFee_aaplc() public {
        _feeCase(0, "AAPLc");
    }

    function test_deployedCapFee_amznc() public {
        _feeCase(1, "AMZNc");
    }

    function test_deployedCapFee_googlc() public {
        _feeCase(2, "GOOGLc");
    }

    function test_deployedCapFee_metac() public {
        _feeCase(3, "METAc");
    }

    function test_deployedCapFee_msftc() public {
        _feeCase(4, "MSFTc");
    }

    function test_deployedCapFee_nvdac() public {
        _feeCase(5, "NVDAc");
    }

    function test_deployedCapFee_tslac() public {
        _feeCase(6, "TSLAc");
    }

    function test_deployedCapFee_spcxc() public {
        _feeCase(8, "SPCXc");
    }

    /// The charged-fee check must hold when the pool price sits just before an initialized tick, so that a 100 USDC
    /// probe sale crosses it (what made the TSLAc fee case fail at Base block 68,295,535: liquidity changed inside
    /// the probe, and the fee was measured with the liquidity before it).
    function test_chargedFee_probeNextToATick_tslac() public {
        uint256 stock = 6;
        _guardedLoanAtTheOracle(stock); // the same setup as the fee case
        // The fee first: measured on the fork, a fee set after the move in the same block reads 158 (the fee the
        // move's swaps ran at), and in the next block the dynamic part adds to it.
        _setPoolFee(stock, 20_000);
        _moveNextToATick(stock);
        _chargedFeeIsTheFeeSet(stock, 20_000);
    }

    /// Moves the pool price to the last point before a 100 USDC sale step crosses an initialized tick.
    function _moveNextToATick(uint256 stock) internal {
        address pool = address(_pool(stock));
        uint256 snapshot = vm.snapshotState();
        ExactOutputSeller seller = new ExactOutputSeller();
        uint160 start;
        for (uint256 i; i < 300 && start == 0; ++i) {
            (uint160 sqrtBefore,,,,,) = IPoolPrice(pool).slot0();
            uint128 liquidity = IPoolLiquidity(pool).liquidity();
            seller.sell(ISellerPool(pool), 100e6, type(uint256).max);
            if (IPoolLiquidity(pool).liquidity() != liquidity) start = sqrtBefore;
        }
        vm.revertToState(snapshot);
        assertGt(start, 0, "a tick is crossed within 30,000 USDC of sales");
        mover.moveTo(_pool(stock), start);
        (uint160 sqrtNow,,,,,) = IPoolPrice(pool).slot0();
        assertEq(sqrtNow, start, "the pool price is next to the tick");
    }

    function _feeCase(uint256 stock, string memory name) internal {
        uint256 cap = new DeployMainnet().sliceCaps()[stock];
        _guardedLoanAtTheOracle(stock);
        console.log(name);
        console.log("  pool USDC side", IERC20(USDC).balanceOf(address(_pool(stock))));
        uint256 dynamicFee = _pool(stock).fee();
        _chargedFeeIsTheFeeSet(stock, 20_000);
        (, uint24 moduleMax,) = IFeeConfig(FEE_MODULE_ADDRESS).dynamicFeeConfig(address(_pool(stock)));
        console.log("  deployed cap", cap);
        console.log("  pool fee now / module max for this pool, ppm", dynamicFee, moduleMax);

        (bool fillsAtMax, bytes4 atMax) = _tryProtectAtFee(stock, cap, moduleMax);
        console.log("  at the module max fee: fills", fillsAtMax);
        console.logBytes4(atMax);
        if (moduleMax >= 25_000) {
            assertEq(atMax, TutelaGuard.FeeAtCeiling.selector, "the guard refuses a fee at or above its ceiling");
        }

        (bool fillsAtTop, bytes4 atTop) = _tryProtectAtFee(stock, cap, 24_999);
        console.log("  at 24,999 ppm (the highest fee the guard accepts): fills", fillsAtTop);
        console.logBytes4(atTop);

        // The highest fee, from the dynamic fee up, at which the deployed cap still fills.
        uint256 lo = dynamicFee;
        (bool fillsAtDynamic, bytes4 atNow) = _tryProtectAtFee(stock, cap, dynamicFee);
        if (!fillsAtDynamic) {
            // Caps are upper bounds only: pool liquidity moves. The one soft case: the deployed cap is refused Oversell at
            // the pool fee of now, and the keeper's size path then finds a slice that fills at that fee. Any other
            // refusal, or no slice, fails.
            console.log("  the deployed cap does not fill at the pool fee of now: above the calm fill limit");
            console.logBytes4(atNow);
            assertEq(atNow, TutelaGuard.Oversell.selector, "the only soft case is Oversell at the pool fee of now");
            _setPoolFee(stock, dynamicFee);
            uint256 send = _keeperSize(cap);
            assertGt(send, 0, "the keeper finds a slice that fills");
            return;
        }
        uint256 hi = 25_000;
        while (hi - lo > FEE_STEP) {
            uint256 mid = (lo + hi) / 2;
            (bool ok,) = _tryProtectAtFee(stock, cap, mid);
            if (ok) lo = mid;
            else hi = mid;
        }
        (, bytes4 above) = _tryProtectAtFee(stock, cap, hi);
        console.log("  highest pool fee that still fills, ppm (to 100)", lo);
        console.log("  first refused fee, ppm", hi);
        console.logBytes4(above);
        _chargedFeeIsTheFeeSet(stock, lo);
        _setPoolFee(stock, lo);
        (uint256 costPpm,) = _protectAtTheCap(stock, cap);
        console.log("  sale cost vs oracle at that fee, ppm", costPpm);
    }

    /// The fee set is the fee a sale pays: a 100 USDC sale inside one tick range, on a copy of the state, pays `feePpm`
    /// of its net stock input (as ChargedFee.t.sol measures it). Without this the fee search could move only what the
    /// guard reads. The net input is liquidity x price move, true only inside one tick range: a probe sale that crosses
    /// a tick (the pool liquidity changes) is not measured, and the next probe starts past that tick (at most 5).
    function _chargedFeeIsTheFeeSet(uint256 stock, uint256 feePpm) internal {
        uint256 snapshot = vm.snapshotState();
        _setPoolFee(stock, feePpm);
        ExactOutputSeller seller = new ExactOutputSeller();
        address pool = address(_pool(stock));
        uint256 paidPpm;
        uint256 probes;
        bool measured;
        while (!measured && probes < 5) {
            (uint160 sqrtBefore,,,,,) = IPoolPrice(pool).slot0();
            uint128 liquidity = IPoolLiquidity(pool).liquidity();
            uint256 stockIn = seller.sell(ISellerPool(pool), 100e6, type(uint256).max);
            ++probes;
            (uint160 sqrtAfter,,,,,) = IPoolPrice(pool).slot0();
            if (IPoolLiquidity(pool).liquidity() != liquidity) continue; // crossed a tick
            uint256 netIn = Math.mulDiv(liquidity, sqrtAfter - sqrtBefore, 1 << 96, Math.Rounding.Ceil);
            paidPpm = (stockIn - netIn) * 1e6 / netIn;
            measured = true;
        }
        console.log("  fee set / fee a sale paid, ppm of net input", feePpm, paidPpm);
        console.log("  probe sales (those that crossed a tick are not measured)", probes);
        vm.revertToState(snapshot); // the fee set goes back with the state; each later try sets its own
        assertTrue(measured, "a probe sale stayed in one tick range");
        assertApproxEqAbs(paidPpm, feePpm * 1e6 / (1e6 - feePpm), 10, "a sale pays the fee set");
    }

    /// Protect at a pool fee, on a copy of the state.
    function _tryProtectAtFee(uint256 stock, uint256 repay, uint256 feePpm) internal returns (bool ok, bytes4 refusal) {
        uint256 snapshot = vm.snapshotState();
        _setPoolFee(stock, feePpm);
        (ok, refusal) = _tryProtect(repay);
        vm.revertToState(snapshot);
    }

    /// Sets the pool's fee the way Aerodrome does: the factory's swap fee manager sets a custom fee on the fee module.
    /// The pool then reports and charges it (checked by _chargedFeeIsTheFeeSet).
    function _setPoolFee(uint256 stock, uint256 feePpm) internal {
        address pool = address(_pool(stock));
        address manager = ISwapFeeManagerOf(IPoolFactoryOf(pool).factory()).swapFeeManager();
        vm.prank(manager);
        IFeeConfig(FEE_MODULE_ADDRESS).setCustomFee(pool, uint24(feePpm));
        assertEq(_pool(stock).fee(), feePpm, "the pool reports the fee set");
    }

    // ------------------------------------------------------------------ helpers

    function _measure(uint256 stock, string memory name) internal returns (Measured memory m) {
        _guardedLoanAtTheOracle(stock);
        m.poolUsdc = IERC20(USDC).balanceOf(address(_pool(stock)));
        uint256 hi = m.poolUsdc;
        (bool hiFills,) = _tryProtect(hi);
        assertFalse(hiFills, "a slice of the whole USDC side cannot fill");
        uint256 lo = 0;
        while (hi - lo > STEP) {
            uint256 mid = (lo + hi) / 2;
            (bool ok,) = _tryProtect(mid);
            if (ok) lo = mid;
            else hi = mid;
        }
        m.fills = lo;
        m.refused = hi;
        (, m.refusal) = _tryProtect(hi);
        m.cap = lo / ROUND * ROUND;
        assertGt(m.cap, 0, "some slice fills at the oracle price");
        (m.costPpm, m.gas) = _protectAtTheCap(stock, m.cap);
        (m.secondFills, m.secondRefusal) = _secondSliceAtTheCap(stock, m.cap);

        console.log(name);
        console.log("  block", block.number);
        console.log("  pool USDC side (6 decimals)", m.poolUsdc);
        console.log("  largest repay that fills", m.fills);
        console.log("  first refused repay", m.refused);
        console.logBytes4(m.refusal);
        console.log("  deploy cap (rounded down to 1,000 USDC)", m.cap);
        console.log("  sale cost at the cap vs oracle, ppm", m.costPpm);
        console.log("  protect execution gas at the cap", m.gas);
        console.log("  second slice at the cap, 120 s later, fills", m.secondFills);
        console.logBytes4(m.secondRefusal);
    }

    /// As in TutelaGuardWindow.t.sol: the pool at the oracle price, a $1.6M loan at 1.02, the guard on with rule
    /// 1.35 / 1.60, no binding slice cap.
    function _guardedLoanAtTheOracle(uint256 stock) internal {
        _standIn(stock);
        _poolAtTheOracle(stock);
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
        _openLoan(stock, 1_600_000e8 * 1e8 / price, 1.02e18);
        _setup(stock, type(uint256).max);
        vm.prank(borrower);
        guard.setRule(1.35e18, 1.6e18);
    }

    /// Protect for `repay` on a copy of the state; returns whether it went through, and the error selector if not.
    function _tryProtect(uint256 repay) internal returns (bool ok, bytes4 refusal) {
        uint256 snapshot = vm.snapshotState();
        vm.prank(keeper);
        try guard.protect(borrower, false, repay) {
            // The guard repays less than asked when its own repay (to the target) is smaller: not a fill at this size.
            ok = guard.budgetOf(borrower).repaidInWindow == repay;
            if (!ok) refusal = bytes4(0xffffffff);
        } catch (bytes memory reason) {
            refusal = bytes4(reason);
        }
        vm.revertToState(snapshot);
    }

    /// As in TutelaGuardWindow.t.sol, on a copy: one slice at the cap, the Aave oracle follows the pool to its new price
    /// (the market fell with the sale), 120 s pass with no trade (a new budget window; the TWAP and the fee settle),
    /// then a second slice at the cap. A fork has no arbitrage, so this is the guard's own recovery, not the market's.
    function _secondSliceAtTheCap(uint256 stock, uint256 cap) internal returns (bool fills, bytes4 refusal) {
        uint256 snapshot = vm.snapshotState();
        vm.prank(keeper);
        guard.protect(borrower, false, cap);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 usdPrice = _spot(stock) * oracle.getReservePrice(USDC_RESERVE) / 1e18;
        vm.mockCall(address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (stock)), abi.encode(usdPrice));
        vm.warp(block.timestamp + 120);
        vm.roll(block.number + 60);
        (fills, refusal) = _tryProtect(cap);
        vm.clearMockedCalls();
        vm.revertToState(snapshot);
    }

    /// The protect at the cap, on a copy: its sale cost against the oracle (ppm) and its execution gas.
    function _protectAtTheCap(uint256 stock, uint256 cap) internal returns (uint256 costPpm, uint256 gas) {
        uint256 snapshot = vm.snapshotState();
        vm.recordLogs();
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, cap);
        assertEq(plan.repay, cap, "the cap is the repay, not cut");
        vm.prank(keeper);
        uint256 before = gasleft();
        guard.protect(borrower, false, cap);
        gas = before - gasleft();
        assertEq(plan.stock, stock, "the guarded stock");
        (uint256 usdcReceived, uint256 stockSold) = _saleOfReceipt();
        uint256 oracleValue = stockSold * plan.oraclePrice / 1e8 / 1e12; // stock 8 decimals, price 18, USDC 6
        costPpm = oracleValue > usdcReceived ? (oracleValue - usdcReceived) * 1e6 / oracleValue : 0;
        vm.revertToState(snapshot);
    }
}
