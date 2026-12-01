// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Vm} from "forge-std/Vm.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {Math} from "@openzeppelin/contracts/utils/math/Math.sol";
import {ReentrancyGuardTransient} from "@openzeppelin/contracts/utils/ReentrancyGuardTransient.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {ITakerPermits, SetUserPositionManagers, WithdrawPermit} from "../src/AavePermits.sol";
import {IGiver, ISpokeOracle} from "../src/AaveV4Money.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {GuardFork} from "./GuardFork.sol";
import {ReentrantStockToken} from "./ReentrantStockToken.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Protect with the real sale: an exact-output swap on the stock's fixed Aerodrome pool, the unsold stock
/// supplied back through the Giver, then the payout and the receipt. The stock tokens are the fork stand-in;
/// the pools' price, liquidity, fee and history are the real pool state (FORK_FACTS.md, Pools).
contract TutelaGuardSaleForkTest is GuardFork {
    bytes32 constant RECEIPT_TOPIC = keccak256(
        "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)"
    );
    bytes32 constant TRANSFER_TOPIC = keccak256("Transfer(address,address,uint256)");

    /// One receipt, decoded. Field order of spec 4.4.
    struct GuardReceipt {
        address borrower;
        uint256 stock;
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
        address caller;
    }

    // ---------------------------------------------------------------- sale and leftover (R4, R49)

    /// Also the fork check of spec 4.4: supply on behalf through the Giver works inside the protect call, so no
    /// wallet fallback is needed (with the stand-in token).
    function test_protect_sellsExactlyTheNeedOnThePool_andPutsTheRestBackInTheLoan() public {
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);
        address pool = guard.pool(NVDAC);
        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        uint256 poolUsdcBefore = _usdcOf(pool);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 debtBefore = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);

        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        vm.prank(keeper);
        guard.protect(borrower, false);

        assertEq(poolUsdcBefore - _usdcOf(pool), plan.need, "the pool paid exactly the need");
        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        assertGt(sold, 0, "sold stock to the pool");
        assertLt(sold, plan.slice, "sold less than the slice");
        assertEq(
            suppliedBefore - LOAN.getUserSuppliedAssets(NVDAC, borrower), sold, "only the sold stock left the loan"
        );
        assertApproxEqAbs(debtBefore - LOAN.getUserTotalDebt(USDC_RESERVE, borrower), plan.repay, 1, "repaid");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// The oracle sits above the pool by more than the band, so the floor is above what the pool pays: the pool
    /// asks for more stock than the floor allows and the whole call reverts with nothing changed.
    function test_protect_oversellAttempt_revertsWithNothingChanged() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        _nvdacOracleAtTwapTimes(10_500);
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 allowance = _allowanceLeft(NVDAC);

        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);

        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(NVDAC, borrower), supplied, "stock unchanged");
        assertEq(_allowanceLeft(NVDAC), allowance, "allowance unchanged");
    }

    /// R26, R52: the highest oracle price at which protect still sells puts the floor exactly at the pool's
    /// price for the need: the sale uses the whole slice, nothing is resupplied, and Morpho, the fee and the tip
    /// are all paid. One price unit higher, the pool asks for one stock unit more than the floor allows.
    function test_protect_saleExactlyAtTheFloor_usesTheWholeSlice_andPaysMorphoFeeAndTip() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        uint256 twapEquivalent = _nvdacOracleAtTwapTimes(10_000);
        uint256 low = twapEquivalent * 9_900 / 10_000;
        uint256 high = twapEquivalent * 10_500 / 10_000;
        assertTrue(_protectSucceedsAt(low), "sells below the boundary");
        assertFalse(_protectSucceedsAt(high), "refuses above the boundary");
        while (high - low > 1) {
            uint256 mid = (low + high) / 2;
            if (_protectSucceedsAt(mid)) low = mid;
            else high = mid;
        }

        _mockNvdacOracle(high);
        vm.expectPartialRevert(TutelaGuard.Oversell.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);

        _mockNvdacOracle(low);
        uint256 feeBefore = _usdcOf(feeRecipient);
        uint256 keeperBefore = _usdcOf(keeper);
        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false);
        GuardReceipt memory r = _receipt();

        assertEq(r.repay, 1_000e6, "the slice cap set the repay");
        assertEq(r.stockSold, r.stockWithdrawn, "the sale used the whole slice");
        assertEq(r.stockResupplied, 0, "nothing left to resupply");
        assertEq(_usdcOf(feeRecipient) - feeBefore, 1e6, "fee: 0.1% of 1,000 USDC");
        assertEq(_usdcOf(keeper) - keeperBefore, 1e6, "tip: 0.1% of 1,000 USDC");
        _assertGuardHoldsNothing(NVDAC);
    }

    /// R49: the guard's sale works on all 8 pools of the CL factory.
    function test_protect_onEveryStockPool_sellsTheNeedAndHoldsNothing() public {
        for (uint256 stock; stock < 9; stock++) {
            if (stock == USDC_RESERVE) continue;
            (borrower, borrowerKey) = makeAddrAndKey(string.concat("borrower", vm.toString(stock)));
            uint256 price = ISpokeOracle(LOAN.ORACLE()).getReservePrice(stock);
            // About $10,000 of the stock.
            _openLoan(stock, 10_000e8 * 1e8 / price, 1.5e18);
            _setup(stock, type(uint256).max);
            _priceFallsTo(stock, 1.1e18);
            address pool = guard.pool(stock);
            uint256 poolUsdcBefore = _usdcOf(pool);
            uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;

            TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
            vm.prank(keeper);
            guard.protect(borrower, false);

            assertEq(poolUsdcBefore - _usdcOf(pool), plan.need, "the pool paid exactly the need");
            assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "health factor rises");
            _assertGuardHoldsNothing(stock);
        }
    }

    // ---------------------------------------------------------------- payout (R43)

    /// Payout order after the sale: Morpho takes the flash loan back, then the fee, the tip, and the USDC left
    /// over to the borrower. Here 0.5 USDC sent to the guard before the call is the left-over USDC.
    function test_payout_inOrder_morphoFeeTipThenDustToTheBorrower_andTheGuardHoldsNothing() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        vm.prank(MORPHO);
        assertTrue(IERC20(USDC).transfer(address(guard), 0.5e6), "stray USDC on the guard");
        uint256 borrowerBefore = _usdcOf(borrower);

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false);
        Vm.Log[] memory logs = vm.getRecordedLogs();

        address[] memory to = new address[](4);
        uint256[] memory amount = new uint256[](4);
        uint256 n;
        bool morphoSeen;
        for (uint256 i; i < logs.length; i++) {
            Vm.Log memory l = logs[i];
            if (l.emitter != USDC || l.topics[0] != TRANSFER_TOPIC) continue;
            if (address(uint160(uint256(l.topics[1]))) != address(guard)) continue;
            address recipient = address(uint160(uint256(l.topics[2])));
            if (recipient == MORPHO) morphoSeen = true;
            if (!morphoSeen) continue;
            to[n] = recipient;
            amount[n] = abi.decode(l.data, (uint256));
            n++;
        }
        assertEq(n, 4, "four payouts after the sale");
        assertEq(to[0], MORPHO, "1: Morpho");
        assertEq(amount[0], 1_000e6, "Morpho gets the flash loan back");
        assertEq(to[1], feeRecipient, "2: fee");
        assertEq(amount[1], 1e6, "fee 0.1% of the repay");
        assertEq(to[2], keeper, "3: tip to the caller");
        assertEq(amount[2], 1e6, "tip 0.1% of the repay");
        assertEq(to[3], borrower, "4: left-over USDC to the borrower");
        assertEq(_usdcOf(borrower) - borrowerBefore, 0.5e6, "the borrower gets the left-over USDC");
        _assertGuardHoldsNothing(NVDAC);
    }

    function test_fee_roundsDown() public {
        _guardedNvdacBesideFallingAaplc(5_999_999);
        uint256 before = _usdcOf(feeRecipient);
        vm.prank(keeper);
        guard.protect(borrower, true);
        assertEq(_usdcOf(feeRecipient) - before, 5_999, "0.1% of 5.999999 USDC, rounded down");
    }

    // ---------------------------------------------------------------- tip (R28)

    function test_tip_isTheShareOfTheRepay_betweenTheMinimumAndTheCeiling() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        assertEq(_tipPaid(false), 1e6, "0.1% of 1,000 USDC");
    }

    function test_tip_isTheCeiling_onALargeRepay() public {
        _guardedNvdacBesideFallingAaplc(100_000e6);
        assertGt(guard.previewProtect(borrower, false).repay, 25_000e6, "a repay above 25,000 USDC");
        assertEq(_tipPaid(false), 25e6, "0.1% of the repay is above 25 USDC, held to the 25 USDC ceiling");
    }

    function test_tip_isTheMinimum_onASmallRepay() public {
        _guardedNvdacBesideFallingAaplc(50e6);
        assertEq(_tipPaid(false), 0.1e6, "0.1% of 50 USDC is 0.05, raised to the 0.10 minimum");
    }

    /// Under 5 USDC of repay the X% limit (2%) takes the tip below the minimum tip.
    function test_tip_isHeldToTwoPercent_onATinyRepay() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 1.14e18);
        TutelaGuard.Plan memory plan = guard.previewProtect(borrower, false);
        assertLt(plan.repay, 5e6, "a repay under 5 USDC");
        uint256 tip = _tipPaid(false);
        assertLt(tip, 0.1e6, "under the minimum tip");
        assertEq(tip, plan.repay / 50, "2% of the repay");
    }

    function test_tip_zeroOnRequest_paysTheCallerNothing() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        assertEq(_tipPaid(true), 0, "no tip");
    }

    // ---------------------------------------------------------------- small loans (R10)

    function test_twentyDollarLoan_isProtected_withATip() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 1.14e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        guard.protect(borrower, false);
        assertGe(LOAN.getUserAccountData(borrower).healthFactor, 1.25e18, "at or above the target");
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "rises");
        _assertGuardHoldsNothing(NVDAC);
    }

    function test_twentyDollarLoan_isProtected_withZeroTip_andRepaidInFull() public {
        _supply(NVDAC, 1e8);
        _borrowExactly(20e6);
        _setup(NVDAC, 1e8);
        _priceFallsTo(NVDAC, 0.3e18);
        uint256 keeperBefore = _usdcOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, true);
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 0, "debt repaid in full");
        assertEq(_usdcOf(keeper), keeperBefore, "zero tip");
        _assertGuardHoldsNothing(NVDAC);
    }

    // ---------------------------------------------------------------- receipt (R30)

    function test_receipt_carriesEveryFieldOfTheProtect() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        address pool = guard.pool(NVDAC);
        IERC20 stock = IERC20(LOAN.getReserve(NVDAC).underlying);
        uint256 poolUsdcBefore = _usdcOf(pool);
        uint256 poolStockBefore = stock.balanceOf(pool);
        uint256 suppliedBefore = LOAN.getUserSuppliedAssets(NVDAC, borrower);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        uint256 feeBefore = _usdcOf(feeRecipient);
        uint256 keeperBefore = _usdcOf(keeper);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        uint256 oraclePrice = oracle.getReservePrice(NVDAC) * 1e18 / oracle.getReservePrice(USDC_RESERVE);

        vm.recordLogs();
        vm.prank(keeper);
        guard.protect(borrower, false);
        GuardReceipt memory r = _receipt();

        assertEq(r.borrower, borrower, "borrower");
        assertEq(r.stock, NVDAC, "stock");
        assertEq(r.repay, 1_000e6, "repay");
        uint256 sold = stock.balanceOf(pool) - poolStockBefore;
        assertEq(r.stockSold, sold, "stock sold = what the pool got");
        assertEq(r.stockWithdrawn - r.stockResupplied, sold, "withdrawn - resupplied = sold");
        assertEq(
            suppliedBefore - LOAN.getUserSuppliedAssets(NVDAC, borrower), sold, "the loan lost only the sold stock"
        );
        assertEq(r.usdcReceived, poolUsdcBefore - _usdcOf(pool), "USDC received = what the pool paid");
        assertEq(r.usdcReceived, 1_002e6, "repay + fee + tip");
        assertEq(r.oraclePrice, oraclePrice, "oracle price, USDC per stock");
        assertGt(r.twapPrice, r.oraclePrice, "the pool's TWAP is above the fallen oracle");
        assertEq(r.floorPrice, Math.ceilDiv(r.twapPrice * 9_750, 10_000), "floor = max(oracle, TWAP) less 2.5%");
        assertGe(r.usdcReceived * 1e8 * 1e18 / (r.stockSold * 1e6), r.floorPrice, "sold at or above the floor");
        assertEq(r.fee, _usdcOf(feeRecipient) - feeBefore, "fee");
        assertEq(r.tip, _usdcOf(keeper) - keeperBefore, "tip");
        assertEq(r.healthFactorBefore, hfBefore, "health factor before");
        assertEq(r.healthFactorAfter, LOAN.getUserAccountData(borrower).healthFactor, "health factor after");
        assertEq(r.caller, keeper, "caller");
    }

    // ---------------------------------------------------------------- guards on the money path (R12, R31)

    function test_swapCallback_fromAStranger_reverts() public {
        vm.expectRevert(TutelaGuard.NotThePool.selector);
        vm.prank(keeper);
        guard.uniswapV3SwapCallback(0, 1, abi.encode(uint256(1)));
    }

    function test_swapCallback_fromThePoolOutsideASale_reverts() public {
        address pool = guard.pool(NVDAC);
        vm.expectRevert(TutelaGuard.NotThePool.selector);
        vm.prank(pool);
        guard.uniswapV3SwapCallback(0, 1, abi.encode(uint256(1)));
    }

    function test_morphoCallback_direct_reverts() public {
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(keeper);
        guard.onMorphoFlashLoan(1e6, "");
        vm.expectRevert(TutelaGuard.NotMorpho.selector);
        vm.prank(MORPHO);
        guard.onMorphoFlashLoan(1e6, "");
    }

    /// A stock token that calls protect again while the guard moves it: the inner call is refused.
    function test_protect_reenteredDuringTheSale_reverts() public {
        ReentrantStockToken hostile = new ReentrantStockToken(guard, borrower);
        address token = LOAN.getReserve(NVDAC).underlying;
        vm.etch(token, address(hostile).code);
        ReentrantStockToken(token).mint(LOAN.getReserve(NVDAC).hub, 1e18);
        _openLoan(NVDAC, 100e8, 1.5e18);
        _setup(NVDAC, 100e8);
        _priceFallsTo(NVDAC, 1.1e18);

        vm.expectRevert(ReentrancyGuardTransient.ReentrancyGuardReentrantCall.selector);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    /// A loan with AAPLc and NVDAc, NVDAc guarded: protect never withdraws or sells AAPLc.
    function test_protect_onAMultiStockLoan_neverTouchesTheUnguardedStock() public {
        _guardedNvdacBesideFallingAaplc(1_000e6);
        uint256 aaplcSupplied = LOAN.getUserSuppliedAssets(AAPLC, borrower);
        address aaplcPool = guard.pool(AAPLC);
        uint256 aaplcPoolUsdc = _usdcOf(aaplcPool);
        uint256 nvdacSupplied = LOAN.getUserSuppliedAssets(NVDAC, borrower);

        vm.prank(keeper);
        guard.protect(borrower, false);

        assertEq(LOAN.getUserSuppliedAssets(AAPLC, borrower), aaplcSupplied, "AAPLc untouched");
        assertEq(_usdcOf(aaplcPool), aaplcPoolUsdc, "AAPLc pool untouched");
        assertLt(LOAN.getUserSuppliedAssets(NVDAC, borrower), nvdacSupplied, "NVDAc sold");
        _assertGuardHoldsNothing(AAPLC);
        _assertGuardHoldsNothing(NVDAC);
    }

    // ---------------------------------------------------------------- deploy

    function test_constructor_refusesAPoolOfAnotherStock() public {
        address[9] memory pools = _pools();
        (pools[AAPLC], pools[NVDAC]) = (pools[NVDAC], pools[AAPLC]);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WrongPool.selector, AAPLC));
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), feeRecipient, deployer);
    }

    function test_constructor_refusesAPoolOnTheUsdcReserve() public {
        address[9] memory pools = _pools();
        pools[USDC_RESERVE] = pools[NVDAC];
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.WrongPool.selector, USDC_RESERVE));
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), feeRecipient, deployer);
    }

    function test_constructor_refusesNoFeeRecipient() public {
        address[9] memory pools = _pools();
        vm.expectRevert(TutelaGuard.NoFeeRecipient.selector);
        new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, pools, _caps(1e6), address(0), deployer);
    }

    // ---------------------------------------------------------------- Builder Code (R44)

    /// The Builder Code bytes from the shared config, appended to the calldata of Aave's spoke, Giver and Taker
    /// and of the guard: each call is accepted and does its work. The guard holds no Builder Code itself.
    function test_builderCodeBytesAppended_areAcceptedByAaveAndTheGuard() public {
        bytes memory code = bytes(vm.parseJsonString(vm.readFile("config/tutela.json"), ".builderCode.value"));
        assertGt(code.length, 0, "a Builder Code test value");
        StandInStockToken nvdac = _standIn(NVDAC);
        nvdac.mint(borrower, 100e8);

        vm.startPrank(borrower);
        nvdac.approve(SPOKE, 100e8);
        _callWith(SPOKE, abi.encodeCall(ISpoke.supply, (NVDAC, 100e8, borrower)), code);
        _callWith(SPOKE, abi.encodeCall(ISpoke.setUsingAsCollateral, (NVDAC, true, borrower)), code);
        _callWith(SPOKE, abi.encodeCall(ISpoke.borrow, (USDC_RESERVE, 5_000e6, borrower)), code);
        vm.stopPrank();
        assertApproxEqAbs(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 5_000e6, 2, "spoke borrow accepted");

        (SetUserPositionManagers memory m, WithdrawPermit memory p) = _setupMessages(NVDAC, 50e8);
        bytes memory setupCall = abi.encodeCall(
            TutelaGuard.setup, (m, _sign(_managersDigest(m)), p, _sign(_permitDigest(p)), 1.15e18, 1.25e18)
        );
        vm.prank(borrower);
        _callWith(address(guard), setupCall, code);
        assertTrue(guard.ruleOf(borrower).active, "guard setup accepted");

        vm.startPrank(borrower);
        IERC20(USDC).approve(GIVER, 1e6);
        _callWith(GIVER, abi.encodeCall(IGiver.repayOnBehalfOf, (SPOKE, USDC_RESERVE, 1e6, borrower)), code);
        vm.stopPrank();
        assertApproxEqAbs(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), 4_999e6, 2, "Giver repay accepted");

        WithdrawPermit memory topUp = _permit(NVDAC, 60e8);
        vm.prank(borrower);
        _callWith(
            TAKER, abi.encodeCall(ITakerPermits.approveWithdrawWithSig, (topUp, _sign(_permitDigest(topUp)))), code
        );
        assertEq(_allowanceLeft(NVDAC), 60e8, "Taker permit accepted");

        _priceFallsTo(NVDAC, 1.1e18);
        uint256 hfBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.prank(keeper);
        _callWith(address(guard), abi.encodeCall(TutelaGuard.protect, (borrower, false)), code);
        assertGt(LOAN.getUserAccountData(borrower).healthFactor, hfBefore, "guard protect accepted");
    }

    // ---------------------------------------------------------------- helpers

    /// A loan whose health factor falls by AAPLc while the guarded NVDAc keeps its oracle price, with the slice
    /// cap at `cap`, so the repay is exactly the cap and the NVDAc oracle can move without moving the repay.
    function _guardedNvdacBesideFallingAaplc(uint256 cap) internal {
        guard = _deployGuard(_caps(cap));
        _supply(AAPLC, 1_000e8);
        _supply(NVDAC, 200e8);
        _borrowTo(1.5e18);
        _setup(NVDAC, type(uint256).max);
        _priceFallsTo(AAPLC, 1.05e18);
    }

    /// Mocks the NVDAc oracle at the pool's TWAP x `bps` / 10,000 (in the oracle's USD, 8 decimals) and returns
    /// the oracle price equal to the TWAP.
    function _nvdacOracleAtTwapTimes(uint256 bps) internal returns (uint256 twapEquivalent) {
        uint256 usdcPrice = ISpokeOracle(LOAN.ORACLE()).getReservePrice(USDC_RESERVE);
        twapEquivalent = guard.previewProtect(borrower, false).twapPrice * usdcPrice / 1e18;
        _mockNvdacOracle(twapEquivalent * bps / 10_000);
    }

    function _mockNvdacOracle(uint256 price) internal {
        vm.mockCall(LOAN.ORACLE(), abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)), abi.encode(price));
    }

    function _protectSucceedsAt(uint256 price) internal returns (bool ok) {
        uint256 snapshot = vm.snapshotState();
        _mockNvdacOracle(price);
        vm.prank(keeper);
        try guard.protect(borrower, false) {
            ok = true;
        } catch {}
        vm.revertToState(snapshot);
    }

    function _tipPaid(bool zeroTip) internal returns (uint256) {
        uint256 before = _usdcOf(keeper);
        vm.prank(keeper);
        guard.protect(borrower, zeroTip);
        return _usdcOf(keeper) - before;
    }

    function _receipt() internal view returns (GuardReceipt memory r) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        uint256 found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter != address(guard) || logs[i].topics[0] != RECEIPT_TOPIC) continue;
            found++;
            r.borrower = address(uint160(uint256(logs[i].topics[1])));
            r.stock = uint256(logs[i].topics[2]);
            r.caller = address(uint160(uint256(logs[i].topics[3])));
            uint256[12] memory f = abi.decode(logs[i].data, (uint256[12]));
            (r.repay, r.stockWithdrawn, r.stockSold, r.stockResupplied) = (f[0], f[1], f[2], f[3]);
            (r.usdcReceived, r.oraclePrice, r.twapPrice, r.floorPrice) = (f[4], f[5], f[6], f[7]);
            (r.fee, r.tip, r.healthFactorBefore, r.healthFactorAfter) = (f[8], f[9], f[10], f[11]);
        }
        assertEq(found, 1, "one receipt");
    }

    function _callWith(address target, bytes memory data, bytes memory suffix) internal {
        (bool ok, bytes memory reason) = target.call(bytes.concat(data, suffix));
        if (!ok) {
            assembly ("memory-safe") {
                revert(add(reason, 32), mload(reason))
            }
        }
    }

    function _assertGuardHoldsNothing(uint256 stock) internal view {
        assertEq(_usdcOf(address(guard)), 0, "guard holds no USDC");
        assertEq(IERC20(LOAN.getReserve(stock).underlying).balanceOf(address(guard)), 0, "guard holds no stock");
    }
}
