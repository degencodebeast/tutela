// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {CollateralChecks} from "../src/CollateralChecks.sol";
import {
    ISpokePermits,
    ITakerPermits,
    PositionManagerUpdate,
    SetUserPositionManagers,
    WithdrawPermit
} from "../src/AavePermits.sol";
import {ISpokeLoan, ISpokeOracle} from "../src/AaveV4Money.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {EtchedFeed} from "./EtchedFeed.sol";
import {IAaveSpoke, IAccessManagerCanCall} from "./fork/AaveV4.sol";

interface IAaveOracleSources {
    function getReserveSource(uint256 reserveId) external view returns (address);
}

interface IFeedLatestRound {
    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80);
}

interface ISpokeReserveConfigWrite {
    function updateReserveConfig(uint256 reserveId, IAaveSpoke.ReserveConfig calldata config) external;
}

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Protect and previewProtect on the real guard refuse a loan under its trigger when a collateral reserve is
/// paused or a collateral stock's feed is older than 25 hours. The refusal comes before the flash loan, so the
/// real guard (whose sale is not built yet) is enough. Feeds are etched (same price, chosen update time);
/// pauses are real spoke config changes through a governance stand-in.
contract TutelaGuardChecksForkTest is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;
    uint256 constant USDC_RESERVE = 7;
    uint256 constant NVDAC = 5;
    uint256 constant TSLAC = 6;
    uint256 constant TEST_SLICE_CAP = 10_000_000e6;

    bytes32 constant SET_MANAGERS_TYPEHASH = keccak256(
        "SetUserPositionManagers(address onBehalfOf,PositionManagerUpdate[] updates,uint256 nonce,uint256 deadline)PositionManagerUpdate(address positionManager,bool approve)"
    );
    bytes32 constant UPDATE_TYPEHASH = keccak256("PositionManagerUpdate(address positionManager,bool approve)");
    bytes32 constant WITHDRAW_PERMIT_TYPEHASH = keccak256(
        "WithdrawPermit(address spoke,uint256 reserveId,address owner,address spender,uint256 amount,uint256 nonce,uint256 deadline)"
    );

    ISpokeLoan constant LOAN = ISpokeLoan(SPOKE);
    TutelaGuard guard;
    address keeper = makeAddr("keeper");
    address borrower;
    uint256 borrowerKey;

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        vm.createSelectFork("fork", forkBlock);
        uint256[9] memory caps;
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) caps[r] = TEST_SLICE_CAP;
        }
        guard = new TutelaGuard(SPOKE, GIVER, TAKER, MORPHO, caps, makeAddr("owner"));
        (borrower, borrowerKey) = makeAddrAndKey("borrower");
    }

    function test_guardedStockFeedOlderThan25Hours_protectAndPreviewRefuse() public {
        _guardedLoanUnderTrigger();
        uint256 updatedAt = block.timestamp - 25 hours - 1;
        _etchFeed(NVDAC, updatedAt);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, NVDAC, updatedAt));
    }

    function test_guardedReservePaused_protectAndPreviewRefuse() public {
        _guardedLoanUnderTrigger();
        _pause(NVDAC);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, NVDAC));
    }

    function test_multiStockLoan_otherCollateralStockFeedTooOld_protectAndPreviewRefuse() public {
        _supply(TSLAC, 10e8);
        _guardedLoanUnderTrigger();
        uint256 updatedAt = block.timestamp - 26 hours;
        _etchFeed(TSLAC, updatedAt);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.FeedTooOld.selector, TSLAC, updatedAt));
    }

    function test_multiStockLoan_otherCollateralReservePaused_protectAndPreviewRefuse() public {
        _supply(TSLAC, 10e8);
        _guardedLoanUnderTrigger();
        _pause(TSLAC);
        _expectRefusal(abi.encodeWithSelector(CollateralChecks.ReservePaused.selector, TSLAC));
    }

    // ---------------------------------------------------------------- helpers

    function _expectRefusal(bytes memory reason) internal {
        vm.expectRevert(reason);
        guard.previewProtect(borrower, false);
        vm.expectRevert(reason);
        vm.prank(keeper);
        guard.protect(borrower, false);
    }

    /// NVDAc loan at 1.5 with the guard on (trigger 1.15), then the NVDAc price falls to health factor 1.1.
    function _guardedLoanUnderTrigger() internal {
        _supply(NVDAC, 100e8);
        vm.startPrank(borrower);
        ISpoke(SPOKE).borrow(USDC_RESERVE, 1e6, borrower);
        uint256 k = LOAN.getUserAccountData(borrower).healthFactor * 1e6;
        ISpoke(SPOKE).borrow(USDC_RESERVE, k / 1.5e18 - 1e6, borrower);
        vm.stopPrank();
        _setup(NVDAC, 100e8);
        ISpokeOracle oracle = ISpokeOracle(LOAN.ORACLE());
        for (uint256 i; i < 30; i++) {
            uint256 price = oracle.getReservePrice(NVDAC);
            uint256 hfNow = LOAN.getUserAccountData(borrower).healthFactor;
            vm.mockCall(
                address(oracle),
                abi.encodeCall(ISpokeOracle.getReservePrice, (NVDAC)),
                abi.encode(price * 1.1e18 / hfNow)
            );
        }
        assertLt(LOAN.getUserAccountData(borrower).healthFactor, 1.15e18, "under the trigger");
    }

    function _supply(uint256 reserveId, uint256 amount) internal {
        ISpokeLoan.Reserve memory reserve = LOAN.getReserve(reserveId);
        StandInStockToken token = StandInStockToken(reserve.underlying);
        if (reserve.underlying.code.length <= 1) {
            vm.etch(reserve.underlying, address(new StandInStockToken()).code);
            // The hub checks its token balance against its own books, which the stand-in starts without.
            token.mint(reserve.hub, 1e18);
        }
        token.mint(borrower, amount);
        vm.startPrank(borrower);
        token.approve(SPOKE, amount);
        ISpoke(SPOKE).supply(reserveId, amount, borrower);
        ISpoke(SPOKE).setUsingAsCollateral(reserveId, true, borrower);
        vm.stopPrank();
    }

    /// Replaces the reserve's Aave feed with one that reports the same price, last updated at `updatedAt`.
    function _etchFeed(uint256 reserveId, uint256 updatedAt) internal {
        address feed = IAaveOracleSources(LOAN.ORACLE()).getReserveSource(reserveId);
        (uint80 roundId, int256 answer,,,) = IFeedLatestRound(feed).latestRoundData();
        uint256 healthBefore = LOAN.getUserAccountData(borrower).healthFactor;
        vm.etch(feed, address(new EtchedFeed()).code);
        EtchedFeed(feed).set(roundId, answer, updatedAt);
        assertEq(LOAN.getUserAccountData(borrower).healthFactor, healthBefore, "etched feed keeps the health factor");
    }

    /// Pauses the reserve on the spoke, as Aave governance would for a corporate action.
    function _pause(uint256 reserveId) internal {
        vm.mockCall(
            IAaveSpoke(SPOKE).authority(),
            abi.encodeWithSelector(IAccessManagerCanCall.canCall.selector),
            abi.encode(true, 0)
        );
        IAaveSpoke.ReserveConfig memory config = IAaveSpoke(SPOKE).getReserveConfig(reserveId);
        config.paused = true;
        ISpokeReserveConfigWrite(SPOKE).updateReserveConfig(reserveId, config);
    }

    function _setup(uint256 stock, uint256 allowanceCap) internal {
        SetUserPositionManagers memory m;
        m.onBehalfOf = borrower;
        m.updates = new PositionManagerUpdate[](2);
        m.updates[0] = PositionManagerUpdate(GIVER, true);
        m.updates[1] = PositionManagerUpdate(TAKER, true);
        m.nonce = ISpokePermits(SPOKE).nonces(borrower, 0);
        m.deadline = block.timestamp + 10 minutes;
        WithdrawPermit memory p = WithdrawPermit(
            SPOKE,
            stock,
            borrower,
            address(guard),
            allowanceCap,
            ITakerPermits(TAKER).nonces(borrower, 0),
            block.timestamp + 10 minutes
        );
        bytes32[] memory h = new bytes32[](2);
        for (uint256 i; i < 2; i++) {
            h[i] = keccak256(abi.encode(UPDATE_TYPEHASH, m.updates[i].positionManager, m.updates[i].approve));
        }
        bytes32 managersHash = keccak256(
            abi.encode(SET_MANAGERS_TYPEHASH, m.onBehalfOf, keccak256(abi.encodePacked(h)), m.nonce, m.deadline)
        );
        bytes32 permitHash = keccak256(
            abi.encode(
                WITHDRAW_PERMIT_TYPEHASH, p.spoke, p.reserveId, p.owner, p.spender, p.amount, p.nonce, p.deadline
            )
        );
        bytes memory managersSig =
            _sign(keccak256(abi.encodePacked("\x19\x01", ISpokePermits(SPOKE).DOMAIN_SEPARATOR(), managersHash)));
        bytes memory permitSig =
            _sign(keccak256(abi.encodePacked("\x19\x01", ITakerPermits(TAKER).DOMAIN_SEPARATOR(), permitHash)));
        vm.prank(borrower);
        guard.setup(m, managersSig, p, permitSig, 1.15e18, 1.25e18);
    }

    function _sign(bytes32 digest) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(borrowerKey, digest);
        return abi.encodePacked(r, s, v);
    }
}
