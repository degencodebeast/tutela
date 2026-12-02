// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ICLPool} from "../src/AerodromeCL.sol";
import {ISpokeOracle} from "../src/AaveV4Money.sol";
import {IAaveOracleSources, IFeed} from "../src/CollateralChecks.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {GuardFork} from "./GuardFork.sol";
import {IPoolPrice, PoolMover} from "./PoolMover.sol";

/// Aave V4 spoke liquidation (aave/aave-v4 ISpoke).
interface ISpokeLiquidation {
    function liquidationCall(
        uint256 collateralReserveId,
        uint256 debtReserveId,
        address user,
        uint256 debtToCover,
        bool receiveShares
    ) external;
}

/// Seam 1 fixture for the floor tests on the local copy of Base, at the pinned block: the real guard with the real
/// sale on each stock's pool. Pools are moved by trades in the test (stand-in stock, USDC from Morpho Blue's
/// balance); oracle prices by mocks or etched feeds.
abstract contract FloorFork is GuardFork {
    uint256 constant PPM = 1_000_000;
    uint256 constant CEILING_PPM = 25_000;
    bytes32 constant RECEIPT_TOPIC = keccak256(
        "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)"
    );

    PoolMover mover;

    function setUp() public override {
        super.setUp();
        mover = new PoolMover();
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(address(mover), 3_000_000e6), "mover funded");
    }

    // ---------------------------------------------------------------- helpers

    /// Floor = reference x (1 - band), rounded up; reference = max(oracle, TWAP) from the plan.
    function _floorAt(TutelaGuard.Plan memory plan, uint256 bandPpm) internal pure returns (uint256) {
        return Math.mulDiv(Math.max(plan.oraclePrice, plan.twapPrice), PPM - bandPpm, PPM, Math.Rounding.Ceil);
    }

    function _pool(uint256 stock) internal view returns (ICLPool) {
        return ICLPool(guard.pool(stock));
    }

    /// USDC per whole stock (18 decimals) to the pool's sqrt price: stock units per USDC unit = 1e20 / price.
    function _sqrtPriceFor(uint256 usdcPerStock) internal pure returns (uint160) {
        return uint160(Math.sqrt(Math.mulDiv(1e20, 1 << 192, usdcPerStock)));
    }

    /// The pool's spot price, USDC per whole stock with 18 decimals.
    function _spot(uint256 stock) internal view returns (uint256) {
        (uint160 sqrtPrice,,,,,) = IPoolPrice(guard.pool(stock)).slot0();
        return Math.mulDiv(Math.mulDiv(1e20, 1 << 96, sqrtPrice), 1 << 96, sqrtPrice);
    }

    /// Moves the stock's pool to its oracle price, then lets 150 s pass, so the 60 s TWAP and the fee module's
    /// 120 s mean tick both sit at the new price. Stand-in stock must already be in place.
    function _poolAtTheOracle(uint256 stock) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 usdcPerStock = oracle.getReservePrice(stock) * 1e18 / oracle.getReservePrice(USDC_RESERVE);
        mover.moveTo(_pool(stock), _sqrtPriceFor(usdcPerStock));
        vm.warp(block.timestamp + 150);
        vm.roll(block.number + 75);
    }

    /// The worst measured steady fall (FORK_FACTS.md: GOOGLc, 8.09% in 300 s), replayed on `stock` in 60 steps of
    /// 5 s with the oracle and the pool falling together. The pool must already sit at its oracle price.
    function _steadyFall(uint256 stock) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 start = oracle.getReservePrice(stock);
        uint256 poolStart = _spot(stock);
        for (uint256 step = 1; step <= 60; step++) {
            uint256 left = 1e6 - 80_900 * step / 60;
            vm.warp(block.timestamp + 5);
            vm.roll(block.number + 2);
            vm.mockCall(
                address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (stock)), abi.encode(start * left / 1e6)
            );
            mover.moveTo(_pool(stock), _sqrtPriceFor(poolStart * left / 1e6));
        }
    }

    /// A loan of `stock` alone, guarded, under the trigger by its oracle price.
    function _guardedLoanUnderTrigger(uint256 stock) internal {
        uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
        _openLoan(stock, 20_000e8 * 1e8 / price, 1.5e18);
        _setup(stock, type(uint256).max);
        _priceFallsTo(stock, 1.1e18);
    }

    /// As in the sale tests: NVDAc guarded beside a falling AAPLc, the slice cap at `cap`.
    function _guardedNvdacBesideFallingAaplc(uint256 cap) internal {
        guard = _deployGuard(_caps(cap));
        _supply(AAPLC, 1_000e8);
        _supply(NVDAC, 200e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.05e18);
    }

    function _stockSoldByProtect() internal returns (uint256 sold) {
        uint256 snapshot = vm.snapshotState();
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false, type(uint256).max);
        (, sold) = _saleOfReceipt();
        vm.revertToState(snapshot);
    }

    function _sellsAfterPushTo(uint256 usdcPerStock) internal returns (bool ok) {
        uint256 snapshot = vm.snapshotState();
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(usdcPerStock));
        vm.prank(keeper);
        try guard.protect(borrower, false, type(uint256).max) {
            ok = true;
        } catch {}
        vm.revertToState(snapshot);
    }

    function _saleOfReceipt() internal returns (uint256 usdcReceived, uint256 stockSold) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            (stockSold, usdcReceived) = (f[2], f[4]);
        }
        assertEq(found, 1, "one receipt");
    }

    // ---------------------------------------------------------------- weekend

    /// Friday close: an NVDAc loan at `hf`, guarded, its pool at its oracle price, and its feed etched so it keeps
    /// the Friday price and update time from now on.
    function _fridayClose(uint256 hf) internal returns (EtchedFeed feed) {
        _openLoan(NVDAC, 100e8, hf);
        _setup(NVDAC, 100e8);
        _poolAtTheOracle(NVDAC);
        feed = EtchedFeed(IAaveOracleSources(LOAN.ORACLE()).getReserveSource(NVDAC));
        (uint80 roundId, int256 answer,,,) = IFeed(address(feed)).latestRoundData();
        vm.etch(address(feed), address(new EtchedFeed()).code);
        feed.set(roundId, answer, block.timestamp);
    }

    /// The feed reports `price` (oracle units) now, and the oracle mock (if any) is cleared so Aave reads it.
    function _feedAt(EtchedFeed feed, uint256 price) internal {
        vm.clearMockedCalls();
        (uint80 roundId,,,,) = feed.latestRoundData();
        feed.set(roundId + 1, int256(price), block.timestamp);
    }

    /// Sunday reopen: the first fresh price is the Friday price x `bps` / 10,000, and the pool gaps by the same.
    function _reopen(EtchedFeed feed, uint256 bps) internal {
        (uint80 roundId, int256 answer,,,) = feed.latestRoundData();
        feed.set(roundId + 1, answer * int256(bps) / 10_000, block.timestamp);
        mover.moveTo(_pool(NVDAC), _sqrtPriceFor(_spot(NVDAC) * bps / 10_000));
    }
}
