// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {IERC20} from "forge-std/interfaces/IERC20.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {
    ISpokePermits,
    ITakerPermits,
    PositionManagerUpdate,
    SetUserPositionManagers,
    WithdrawPermit
} from "../src/AavePermits.sol";
import {IGiver, ISpokeLoan, ISpokeOracle, ITakerWithdraw} from "../src/AaveV4Money.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {ForkPort} from "./fork/ForkPort.sol";

interface ICLFactoryPools {
    function getPool(address tokenA, address tokenB, int24 tickSpacing) external view returns (address);
}

/// The guard's fixed pools as a deploy reads them: one stock/USDC pool per stock on the newer Aerodrome CL
/// factory at tick spacing 10 (FORK_FACTS.md, Pools); 0 for the USDC reserve.
library ForkPools {
    address internal constant CL_FACTORY = 0x9CB220581b91b0C83223012FE69688b92aD07a76;
    int24 internal constant TICK_SPACING = 10;
    uint256 internal constant USDC_RESERVE = 7;

    function stockPools(ISpokeLoan spoke) internal view returns (address[9] memory pools) {
        address usdc = spoke.getReserve(USDC_RESERVE).underlying;
        for (uint256 r; r < 9; r++) {
            if (r == USDC_RESERVE) continue;
            pools[r] = ICLFactoryPools(CL_FACTORY).getPool(spoke.getReserve(r).underlying, usdc, TICK_SPACING);
        }
    }
}

/// Seam 1 fixture on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json:
/// a borrower with a loan on the real spoke, the guard's setup through its signatures, and price falls by the
/// Aave oracle. The stock tokens are the fork stand-in (FORK_FACTS.md).
abstract contract GuardFork is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    uint256 constant USDC_RESERVE = 7;
    uint256 constant AAPLC = 0;
    uint256 constant NVDAC = 5;
    uint256 constant SPCXC = 8;

    bytes32 constant SET_MANAGERS_TYPEHASH = keccak256(
        "SetUserPositionManagers(address onBehalfOf,PositionManagerUpdate[] updates,uint256 nonce,uint256 deadline)PositionManagerUpdate(address positionManager,bool approve)"
    );
    bytes32 constant UPDATE_TYPEHASH = keccak256("PositionManagerUpdate(address positionManager,bool approve)");
    bytes32 constant WITHDRAW_PERMIT_TYPEHASH = keccak256(
        "WithdrawPermit(address spoke,uint256 reserveId,address owner,address spender,uint256 amount,uint256 nonce,uint256 deadline)"
    );

    /// Slice caps for the tests, in USDC of repay: high enough not to bind unless a test lowers one.
    uint256 constant TEST_SLICE_CAP = 10_000_000e6;

    ISpokeLoan constant LOAN = ISpokeLoan(SPOKE);
    TutelaGuard guard;
    address deployer = makeAddr("deployer");
    address feeRecipient = makeAddr("feeRecipient");
    address keeper = makeAddr("keeper");
    address borrower;
    uint256 borrowerKey;
    bytes32 spokeDomain;
    bytes32 takerDomain;

    function setUp() public virtual {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        (borrower, borrowerKey) = makeAddrAndKey("borrower");
        spokeDomain = ISpokePermits(SPOKE).DOMAIN_SEPARATOR();
        takerDomain = ITakerPermits(TAKER).DOMAIN_SEPARATOR();
        guard = _deployGuard(_caps(TEST_SLICE_CAP));
    }

    /// The guard under test. The real guard sells on its fixed pools.
    function _deployGuard(uint256[9] memory caps) internal virtual returns (TutelaGuard) {
        return new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, _pools(), caps, feeRecipient, deployer);
    }

    function _pools() internal view returns (address[9] memory) {
        return ForkPools.stockPools(LOAN);
    }

    function _caps(uint256 cap) internal pure returns (uint256[9] memory caps) {
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) caps[r] = cap;
        }
    }

    function _standIn(uint256 reserveId) internal returns (StandInStockToken token) {
        ISpokeLoan.Reserve memory reserve = LOAN.getReserve(reserveId);
        token = StandInStockToken(reserve.underlying);
        if (reserve.underlying.code.length > 1) return token;
        vm.etch(reserve.underlying, address(new StandInStockToken()).code);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        token.mint(reserve.hub, 1e18);
    }

    function _supply(uint256 reserveId, uint256 amount) internal {
        StandInStockToken token = _standIn(reserveId);
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(SPOKE, amount);
        ISpoke(SPOKE).supply(reserveId, amount, borrower);
        ISpoke(SPOKE).setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }

    /// Borrows USDC until the health factor is `hf`; health factor x debt is fixed for a given collateral.
    function _borrowTo(uint256 hf) internal {
        vm.startPrank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, 1e6, borrower);
        uint256 k = LOAN.getUserAccountData(borrower).healthFactor * 1e6;
        ISpoke(SPOKE).borrow(USDC_RESERVE, k / hf - 1e6, borrower);
        vm.stopPrank();
    }

    function _borrowExactly(uint256 amount) internal {
        vm.prank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, amount, borrower);
    }

    function _allowanceLeft(uint256 stock) internal view returns (uint256) {
        return ITakerPermits(TAKER).withdrawAllowance(SPOKE, stock, borrower, address(guard));
    }

    function _topUp(uint256 stock, uint256 amount) internal {
        WithdrawPermit memory p = _permit(stock, amount);
        vm.prank(borrower);
        guard.topUp(p, _sign(_permitDigest(p)));
    }

    /// Both the preview and protect refuse with HealthStaysUnderOne(limit, a health factor under 1), and nothing
    /// moves: debt, guarded stock and allowance stay as they were.
    function _assertRefusedUnderOne(TutelaGuard.RepayLimit limit, bool zeroTip, uint256 maxRepay) internal {
        uint256 stock = guard.ruleOf(borrower).guardedStock;
        uint256 debt = LOAN.getUserTotalDebt(USDC_RESERVE, borrower);
        uint256 supplied = LOAN.getUserSuppliedAssets(stock, borrower);
        uint256 allowance = _allowanceLeft(stock);
        try guard.previewProtect(borrower, zeroTip, maxRepay) {
            assertTrue(false, "the preview refuses");
        } catch (bytes memory err) {
            _assertUnderOne(err, limit);
        }
        vm.prank(keeper);
        try guard.protect(borrower, zeroTip, maxRepay) {
            assertTrue(false, "protect refuses");
        } catch (bytes memory err) {
            _assertUnderOne(err, limit);
        }
        assertEq(LOAN.getUserTotalDebt(USDC_RESERVE, borrower), debt, "debt unchanged");
        assertEq(LOAN.getUserSuppliedAssets(stock, borrower), supplied, "stock unchanged");
        assertEq(_allowanceLeft(stock), allowance, "allowance unchanged");
    }

    /// The modeled health factor in a HealthStaysUnderOne refusal, after checking its limit and that it is under 1.
    function _assertUnderOne(bytes memory err, TutelaGuard.RepayLimit limit) internal pure returns (uint256 hf) {
        assertEq(bytes4(err), TutelaGuard.HealthStaysUnderOne.selector, "refused with HealthStaysUnderOne");
        bytes memory args = new bytes(err.length - 4);
        for (uint256 i; i < args.length; i++) {
            args[i] = err[i + 4];
        }
        TutelaGuard.RepayLimit got;
        (got, hf) = abi.decode(args, (TutelaGuard.RepayLimit, uint256));
        assertEq(uint8(got), uint8(limit), "the limit that set the repay");
        assertLt(hf, 1e18, "modeled health factor under 1");
    }

    /// The guard's two Aave steps done by hand as the guard (repay `repay` USDC, then withdraw `slice` of `stock`),
    /// on a snapshot that is undone: whether Aave lets the withdraw through, and its health factor right after.
    function _aaveRepayThenWithdraw(uint256 stock, uint256 repay, uint256 slice)
        internal
        returns (bool withdrawn, uint256 healthFactor)
    {
        uint256 snap = vm.snapshotState();
        deal(USDC, address(guard), repay);
        vm.startPrank(address(guard));
        IERC20(USDC).approve(GIVER, repay);
        IGiver(GIVER).repayOnBehalfOf(SPOKE, USDC_RESERVE, repay, borrower);
        try ITakerWithdraw(TAKER).withdrawOnBehalfOf(SPOKE, stock, slice, borrower) {
            withdrawn = true;
        } catch {}
        vm.stopPrank();
        healthFactor = LOAN.getUserAccountData(borrower).healthFactor;
        vm.revertToState(snap);
    }

    function _openLoan(uint256 stock, uint256 amount, uint256 hf) internal {
        _supply(stock, amount);
        _borrowTo(hf);
    }

    /// Moves the stock's oracle price so the loan's health factor is about `hf`. With other collateral in the
    /// loan one step overshoots, so it repeats until it settles.
    function _priceFallsTo(uint256 stock, uint256 hf) internal {
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        for (uint256 i; i < 30; i++) {
            uint256 price = oracle.getReservePrice(stock);
            uint256 hfNow = LOAN.getUserAccountData(borrower).healthFactor;
            vm.mockCall(
                address(oracle), abi.encodeCall(ISpokeOracle.getReservePrice, (stock)), abi.encode(price * hf / hfNow)
            );
        }
    }

    function _setup(uint256 stock, uint256 allowanceCap) internal {
        (SetUserPositionManagers memory m, WithdrawPermit memory p) = _setupMessages(stock, allowanceCap);
        vm.prank(borrower);
        guard.setup(m, _sign(_managersDigest(m)), p, _sign(_permitDigest(p)), 1.15e18, 1.25e18);
    }

    function _setupMessages(uint256 stock, uint256 allowanceCap)
        internal
        view
        returns (SetUserPositionManagers memory m, WithdrawPermit memory p)
    {
        m.onBehalfOf = borrower;
        m.updates = new PositionManagerUpdate[](2);
        m.updates[0] = PositionManagerUpdate(GIVER, true);
        m.updates[1] = PositionManagerUpdate(TAKER, true);
        m.nonce = ISpokePermits(SPOKE).nonces(borrower, 0);
        m.deadline = block.timestamp + 10 minutes;
        p = _permit(stock, allowanceCap);
    }

    function _permit(uint256 stock, uint256 amount) internal view returns (WithdrawPermit memory) {
        return WithdrawPermit(
            SPOKE,
            stock,
            borrower,
            address(guard),
            amount,
            ITakerPermits(TAKER).nonces(borrower, 0),
            block.timestamp + 10 minutes
        );
    }

    function _managersDigest(SetUserPositionManagers memory m) internal view returns (bytes32) {
        bytes32[] memory h = new bytes32[](m.updates.length);
        for (uint256 i; i < m.updates.length; i++) {
            h[i] = keccak256(abi.encode(UPDATE_TYPEHASH, m.updates[i].positionManager, m.updates[i].approve));
        }
        bytes32 structHash = keccak256(
            abi.encode(SET_MANAGERS_TYPEHASH, m.onBehalfOf, keccak256(abi.encodePacked(h)), m.nonce, m.deadline)
        );
        return keccak256(abi.encodePacked("\x19\x01", spokeDomain, structHash));
    }

    function _permitDigest(WithdrawPermit memory p) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                WITHDRAW_PERMIT_TYPEHASH, p.spoke, p.reserveId, p.owner, p.spender, p.amount, p.nonce, p.deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", takerDomain, structHash));
    }

    function _sign(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(borrowerKey, digest);
        return abi.encodePacked(r, s, v);
    }

    function _usdcOf(address who) internal view returns (uint256) {
        return IERC20(USDC).balanceOf(who);
    }
}
