// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {console} from "forge-std/console.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {IAaveOracleSources} from "../src/CollateralChecks.sol";
import {GuardFork} from "./GuardFork.sol";

interface IChainlinkFeed {
    function description() external view returns (string memory);
    function decimals() external view returns (uint8);
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

/// Base's L1 fee oracle (OP Stack predeploy).
interface IGasPriceOracle {
    function getL1Fee(bytes memory data) external view returns (uint256);
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json, with the real
/// guard and its real pools (stock stand-in). Sets the tip X% against the gas of the real protect (R28): the gas of a
/// minimum-size (5 USDC) protect and of protects at the NVDAc and MSFTc slice caps, priced at the pinned block's base
/// fee, Base's L1 fee for the calldata and Chainlink's ETH/USD at the pinned block. Each tip must cover 5 times that
/// cost. The values go to FORK_FACTS.md (Pools, gas).
contract TutelaGuardTipGasForkTest is GuardFork {
    uint256 constant MSFTC = 4;
    /// Chainlink ETH/USD on Base, 8 decimals.
    IChainlinkFeed constant ETH_USD = IChainlinkFeed(0x71041dddad3595F9CEd3DcCFBe3D1F4b0a16Bb70);
    IGasPriceOracle constant GAS_PRICE_ORACLE = IGasPriceOracle(0x420000000000000000000000000000000000000F);
    /// The tip covers this many times the transaction's cost.
    uint256 constant MARGIN = 5;
    /// Deploy slice caps (FORK_FACTS.md, baseBand and slice cap per stock).
    uint256 constant NVDAC_CAP = 217_916e6;
    uint256 constant MSFTC_CAP = 160_765e6;

    /// X is the minimum tip over the minimum repay, so a minimum-size repay gets the whole minimum tip, not less.
    function test_tipX_isTheMinimumTipOverTheMinimumRepay() public view {
        assertEq(guard.TIP_MAX_BPS(), 200, "X = 2%");
        assertEq(
            guard.MIN_REPAY() * guard.TIP_MAX_BPS() / 10_000, guard.MIN_TIP(), "X% of 5 USDC is the 0.10 minimum tip"
        );
    }

    /// Gas prices of the pinned block: the base fee and Chainlink's ETH/USD answer.
    function test_gasPrices_atThePinnedBlock() public view {
        assertEq(ETH_USD.description(), "ETH / USD", "the feed");
        assertEq(ETH_USD.decimals(), 8, "8 decimals");
        (, int256 answer,,,) = ETH_USD.latestRoundData();
        assertEq(answer, 168_944_557_917, "ETH at 1,689.45 USD");
        assertEq(block.basefee, 5_000_000, "base fee 0.005 gwei");
    }

    /// A minimum-size protect, uncut: the slice cap is 5 USDC, so the guard's own repay is 5 USDC and the caller asks
    /// for more. The 0.10 USDC tip covers 5 times its cost.
    function test_minimumSizeProtect_tipCoversItsGas() public {
        guard = _deployGuard(_caps(5e6));
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        _measure("NVDAc 5 USDC", 5e6, 0.1e6);
    }

    function test_nvdacCapProtect_tipCoversItsGas() public {
        guard = _deployGuard(_caps(NVDAC_CAP));
        // 10,000 NVDAc (the spoke refused 16,000) falling to 1.0: a repay to target above the cap.
        _openLoan(NVDAC, 10_000e8, 1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(NVDAC, 1.0e18);
        _measure("NVDAc cap", NVDAC_CAP, 25e6);
    }

    function test_msftcCapProtect_tipCoversItsGas() public {
        guard = _deployGuard(_caps(MSFTC_CAP));
        _openLoan(MSFTC, 3_000e8, 1.5e18);
        _setup(MSFTC, type(uint256).max);
        _priceFallsTo(MSFTC, 1.1e18);
        _measure("MSFTc cap", MSFTC_CAP, 25e6);
    }

    /// A stranger's 5 USDC call on a loan whose own repay is far larger is cut: it tips the share, 0.005 USDC, which
    /// is under the call's cost. Farming the borrower with small calls loses money.
    function test_cutFiveUsdcCall_tipIsUnderItsGas() public {
        guard = _deployGuard(_caps(NVDAC_CAP));
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        assertGt(guard.previewProtect(borrower, false, type(uint256).max).repay, 100e6, "the guard's own repay");
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, 5e6);
        assertEq(plan.repay, 5e6, "cut to 5 USDC");
        assertEq(plan.tip, 5_000, "the share, 0.005 USDC");

        uint256 cost = _protectCost("NVDAc cut 5 USDC", plan.stock, 5e6, plan.tip);
        assertLt(plan.tip, cost, "the tip does not pay for the call");
        assertGt(cost - plan.tip, 0.006e6, "the caller loses more than 0.006 USDC per call");
    }

    /// The setup and the preview read the same state as protect, inside this test's transaction. Marking it cold
    /// again makes the measured protect pay for its first touches, as a real transaction does.
    function _coolEverythingProtectTouches(uint256 stock) internal {
        IAaveOracleSources oracle = IAaveOracleSources(LOAN.ORACLE());
        address[13] memory touched = [
            address(guard),
            SPOKE,
            GIVER,
            TAKER,
            MORPHO,
            USDC,
            LOAN.getReserve(stock).underlying,
            LOAN.getReserve(stock).hub,
            LOAN.getReserve(USDC_RESERVE).hub,
            address(oracle),
            oracle.getReserveSource(stock),
            oracle.getReserveSource(USDC_RESERVE),
            guard.pool(stock)
        ];
        for (uint256 i; i < touched.length; i++) {
            vm.cool(touched[i]);
        }
        // The pools' dynamic fee module (FORK_FACTS.md, Charged fee and maximum fee).
        vm.cool(0xC0ed888AfE87ed1AcF01D9f19bB850159e3ce434);
    }

    /// Runs one protect with a caller amount above the guard's repay, checks the repay and tip, and compares the tip
    /// with the transaction's cost: execution gas + 21,000 + calldata gas at the base fee, plus the L1 fee.
    function _measure(string memory name, uint256 repay, uint256 tip) internal {
        uint256 maxRepay = repay + 1_000e6;
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false, maxRepay);
        assertEq(plan.repay, repay, "the guard's own repay, uncut");
        assertEq(plan.tip, tip, "the tip");
        uint256 costUsdc = _protectCost(name, plan.stock, maxRepay, tip);
        assertGe(tip, costUsdc * MARGIN, "the tip covers 5 times the cost");
    }

    /// Runs one protect by the keeper with the caller amount `maxRepay`, cold, and returns its cost in USDC units:
    /// execution gas + 21,000 + calldata gas at the base fee, plus the L1 fee, at Chainlink's ETH/USD.
    function _protectCost(string memory name, uint256 stock, uint256 maxRepay, uint256 tip)
        internal
        returns (uint256 costUsdc)
    {
        bytes memory data = abi.encodeCall(TutelaGuard.protect, (borrower, false, maxRepay));
        _coolEverythingProtectTouches(stock);
        vm.prank(keeper);
        uint256 start = gasleft();
        guard.protect(borrower, false, maxRepay);
        uint256 execution = start - gasleft();

        uint256 calldataGas;
        for (uint256 i; i < data.length; i++) {
            calldataGas += data[i] == 0 ? 4 : 16;
        }
        uint256 l2Gas = execution + 21_000 + calldataGas;
        uint256 l1Fee = GAS_PRICE_ORACLE.getL1Fee(data);
        (, int256 ethUsd,,,) = ETH_USD.latestRoundData();
        // wei x (USD per ETH with 8 decimals) / 1e20 = USDC units (6 decimals).
        costUsdc = (l2Gas * block.basefee + l1Fee) * uint256(ethUsd) / 1e20;
        console.log(name);
        console.log("  execution gas", execution);
        console.log("  transaction gas", l2Gas);
        console.log("  L1 fee (wei)", l1Fee);
        console.log("  cost (USDC units)", costUsdc);
        console.log("  tip (USDC units)", tip);
        console.log("  base fee where the tip only covers the L2 cost (wei)", tip * 1e20 / (uint256(ethUsd) * l2Gas));
    }
}
