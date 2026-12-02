// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {StandInStockToken} from "../../src/fork/StandInStockToken.sol";
import {IAaveSpoke, IAaveOracle} from "./AaveV4.sol";
import {ForkPort} from "./ForkPort.sol";

/// The loan stress of the pause warning against the spoke's own health factor. The cases and the expected health
/// factors are in backend/internal/weekend/testdata/stress-cases.json, which a Go test keeps current. For each case this
/// builds the loan on the fork at the pinned block, checks that the file's prices and collateral factors are the spoke's,
/// lowers the price of every stock reserve by each move (price x (10000 - bps) / 10000, rounded down, as the Go stress
/// does) and compares getUserAccountData's health factor with the file. USDC collateral has a collateral factor of 0 on
/// this spoke, so the mixed case shows that the stress leaves USDC out of the health factor.
contract StressSpokeForkTest is Test {
    IAaveSpoke constant SPOKE = IAaveSpoke(0x17905Db0e4A3514467539956c084180616AE7B8D);
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    uint256 constant USDC = 7;
    /// The debt reads round up by a unit or two; a millionth of a health factor is far above that.
    uint256 constant TOLERANCE = 1e12;

    IAaveOracle oracle;
    IERC20 usdc;
    string fixture;

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        oracle = IAaveOracle(SPOKE.ORACLE());
        usdc = IERC20(SPOKE.getReserve(USDC).underlying);
        fixture = vm.readFile("backend/internal/weekend/testdata/stress-cases.json");
    }

    function test_everyCaseAtEveryMove_matchesTheSpokesHealthFactor() public {
        uint256 cases = _caseCount();
        assertGt(cases, 2, "the file has the cases");
        for (uint256 i = 0; i < cases; i++) {
            _runCase(i);
        }
    }

    function _caseCount() internal view returns (uint256 n) {
        while (_has(string.concat(".cases[", vm.toString(n), "].name"))) n++;
    }

    function _has(string memory key) internal view returns (bool) {
        try this.readName(key) returns (string memory) {
            return true;
        } catch {
            return false;
        }
    }

    function readName(string memory key) external view returns (string memory) {
        return vm.parseJsonString(fixture, key);
    }

    function _runCase(uint256 i) internal {
        string memory p = string.concat(".cases[", vm.toString(i), "]");
        string memory name = vm.parseJsonString(fixture, string.concat(p, ".name"));
        address borrower = makeAddr(name);
        uint256 stocks = 0;
        while (_has(string.concat(p, ".stocks[", vm.toString(stocks), "].symbol"))) stocks++;
        uint256[] memory reserves = new uint256[](stocks);
        uint256[] memory prices = new uint256[](stocks);
        for (uint256 s = 0; s < stocks; s++) {
            string memory sp = string.concat(p, ".stocks[", vm.toString(s), "]");
            reserves[s] = vm.parseJsonUint(fixture, string.concat(sp, ".reserve"));
            prices[s] = vm.parseUint(vm.parseJsonString(fixture, string.concat(sp, ".priceE8")));
            _standIn(reserves[s]);
            _supply(borrower, reserves[s], vm.parseUint(vm.parseJsonString(fixture, string.concat(sp, ".amount"))));
            assertEq(oracle.getReservePrice(reserves[s]), prices[s], string.concat(name, ": file price is the spoke's"));
            assertEq(
                SPOKE.getDynamicReserveConfig(reserves[s], SPOKE.getUserPosition(reserves[s], borrower).dynamicConfigKey)
                    .collateralFactor,
                vm.parseJsonUint(fixture, string.concat(sp, ".factorBps")),
                string.concat(name, ": file collateral factor is the spoke's")
            );
        }
        _supplyUsdcIfAny(borrower, p, name);
        vm.prank(borrower);
        SPOKE.borrow(USDC, vm.parseUint(vm.parseJsonString(fixture, string.concat(p, ".borrow"))), borrower);

        uint256[] memory moves = vm.parseJsonUintArray(fixture, string.concat(p, ".movesBps"));
        string[] memory expected = vm.parseJsonStringArray(fixture, string.concat(p, ".expectedHf"));
        uint256 previous = type(uint256).max;
        for (uint256 m = 0; m < moves.length; m++) {
            for (uint256 s = 0; s < stocks; s++) {
                uint256 lowered = prices[s] * (10_000 - moves[m]) / 10_000;
                vm.mockCall(address(oracle), abi.encodeCall(IAaveOracle.getReservePrice, (reserves[s])), abi.encode(lowered));
            }
            uint256 hf = SPOKE.getUserAccountData(borrower).healthFactor;
            assertApproxEqAbs(hf, vm.parseUint(expected[m]), TOLERANCE, string.concat(name, ": spoke health factor at the move"));
            assertLt(hf, previous, string.concat(name, ": each move lowers the health factor"));
            previous = hf;
            vm.clearMockedCalls();
        }
    }

    function _supplyUsdcIfAny(address borrower, string memory p, string memory name) internal {
        uint256 amount = vm.parseUint(vm.parseJsonString(fixture, string.concat(p, ".usdcAmount")));
        if (amount == 0) return;
        assertEq(oracle.getReservePrice(USDC), vm.parseUint(vm.parseJsonString(fixture, string.concat(p, ".usdcPriceE8"))), string.concat(name, ": USDC price"));
        vm.prank(MORPHO);
        assertTrue(usdc.transfer(borrower, amount), "USDC funding");
        vm.startPrank(borrower);
        usdc.approve(address(SPOKE), amount);
        SPOKE.supply(USDC, amount, borrower);
        SPOKE.setUsingAsCollateral(USDC, true, borrower);
        vm.stopPrank();
        assertEq(
            SPOKE.getDynamicReserveConfig(USDC, SPOKE.getUserPosition(USDC, borrower).dynamicConfigKey).collateralFactor,
            vm.parseJsonUint(fixture, string.concat(p, ".usdcFactorBps")),
            string.concat(name, ": USDC collateral factor")
        );
    }

    /// Puts the plain stand-in token at the stock's address (the native token cannot run on Anvil) and gives the hub a balance.
    function _standIn(uint256 reserveId) internal {
        IAaveSpoke.Reserve memory reserve = SPOKE.getReserve(reserveId);
        if (reserve.underlying.code.length > 1) return;
        vm.etch(reserve.underlying, address(new StandInStockToken()).code);
        StandInStockToken(reserve.underlying).mint(reserve.hub, 1e18);
    }

    function _supply(address borrower, uint256 reserveId, uint256 amount) internal {
        StandInStockToken token = StandInStockToken(SPOKE.getReserve(reserveId).underlying);
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(address(SPOKE), amount);
        SPOKE.supply(reserveId, amount, borrower);
        SPOKE.setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }
}
