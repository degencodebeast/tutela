// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Test} from "forge-std/Test.sol";
import {TutelaGuard} from "../src/TutelaGuard.sol";
import {
    ISpokePermits,
    ITakerPermits,
    PositionManagerUpdate,
    SetUserPositionManagers,
    WithdrawPermit
} from "../src/AavePermits.sol";
import {ISpoke} from "../src/ISpoke.sol";
import {ISpokeLoan} from "../src/AaveV4Money.sol";
import {ForkPools} from "./GuardFork.sol";
import {StandInStockToken} from "../src/fork/StandInStockToken.sol";
import {ForkPort} from "./fork/ForkPort.sol";

/// Seam 1 on the local copy of Base (scripts/start-fork.sh), at the pinned block in config/tutela.json.
/// Setup, rule, top-up and revoke through the guard against the real spoke, Giver and Taker.
contract TutelaGuardSetupForkTest is Test {
    address constant SPOKE = 0x17905Db0e4A3514467539956c084180616AE7B8D;
    address constant GIVER = 0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08;
    address constant TAKER = 0x8481204E528735aF2F3391AD98f36E757A56D695;
    address constant HUB = 0xa4d5947Eb727A052bae69C593FfC84247EC9864E;
    StandInStockToken constant NVDAC = StandInStockToken(0xb20000000000000000000078ee7ce2fE4908108C);
    uint256 constant NVDAC_RESERVE = 5;
    uint256 constant USDC_RESERVE = 7;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;
    address constant MORPHO = 0xBBBBBbbBBb9cC5e90e3b3Af64bdAF62C37EEFFCb;

    bytes32 constant SET_MANAGERS_TYPEHASH = keccak256(
        "SetUserPositionManagers(address onBehalfOf,PositionManagerUpdate[] updates,uint256 nonce,uint256 deadline)PositionManagerUpdate(address positionManager,bool approve)"
    );
    bytes32 constant UPDATE_TYPEHASH = keccak256("PositionManagerUpdate(address positionManager,bool approve)");
    bytes32 constant WITHDRAW_PERMIT_TYPEHASH = keccak256(
        "WithdrawPermit(address spoke,uint256 reserveId,address owner,address spender,uint256 amount,uint256 nonce,uint256 deadline)"
    );

    TutelaGuard guard;
    address deployer = makeAddr("deployer");
    address feeRecipient = makeAddr("feeRecipient");
    address borrower;
    uint256 borrowerKey;
    address stranger = makeAddr("stranger");
    // Read once, so that signing inside a test makes no call that would use up a vm.prank.
    bytes32 spokeDomain;
    bytes32 takerDomain;

    event RuleSet(address indexed borrower, uint256 guardedStock, uint256 trigger, uint256 target);
    event Revoked(address indexed borrower, uint256 guardedStock);

    function setUp() public {
        uint256 forkBlock = vm.parseJsonUint(vm.readFile("config/tutela.json"), ".fork.blockNumber");
        ForkPort.select(forkBlock);
        vm.prank(deployer);
        guard = new TutelaGuard(
            SPOKE, GIVER, TAKER, MORPHO, ForkPools.stockPools(ISpokeLoan(SPOKE)), _caps(), feeRecipient, deployer
        );
        vm.etch(address(NVDAC), address(new StandInStockToken()).code);
        // The hub checks its token balance against its own books, which the stand-in starts without.
        NVDAC.mint(HUB, 1e18);
        (borrower, borrowerKey) = makeAddrAndKey("borrower");
        spokeDomain = ISpokePermits(SPOKE).DOMAIN_SEPARATOR();
        takerDomain = ITakerPermits(TAKER).DOMAIN_SEPARATOR();
    }

    // ---------------------------------------------------------------- setup

    function test_setup_twoSignaturesOneTransaction_approvesManagersGrantsCapAndSetsRule() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);

        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, GIVER), "Giver approved");
        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, TAKER), "Taker approved");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 3e8, "allowance cap");
        TutelaGuard.Rule memory rule = guard.ruleOf(borrower);
        assertEq(rule.trigger, 1.15e18, "trigger");
        assertEq(rule.target, 1.25e18, "target");
        assertEq(rule.guardedStock, NVDAC_RESERVE, "guarded stock");
        assertTrue(rule.active, "rule on");
    }

    function test_setup_strangerSubmitsBorrowersSignatures_reverts() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);

        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        vm.prank(stranger);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "no allowance cap");
        assertFalse(guard.ruleOf(borrower).active, "no rule");
    }

    function test_setup_guardNeverHoldsBorrowRights() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        assertFalse(ISpokePermits(SPOKE).isPositionManager(borrower, address(guard)), "guard is no manager");
    }

    function test_setup_managersSignatureMustApproveExactlyGiverAndTaker() public {
        _stageLoan(borrower, 1.5e18);
        PositionManagerUpdate[][] memory wrong = new PositionManagerUpdate[][](6);
        wrong[0] = _updates2(GIVER, true, address(guard), true); // the guard instead of the Taker
        wrong[1] = _updates2(GIVER, true, GIVER, true); // Giver twice, no Taker
        wrong[2] = _updates2(GIVER, true, TAKER, false); // Taker not approved
        wrong[3] = new PositionManagerUpdate[](1); // Giver only
        wrong[3][0] = PositionManagerUpdate(GIVER, true);
        wrong[4] = new PositionManagerUpdate[](3); // a third manager
        wrong[4][0] = PositionManagerUpdate(GIVER, true);
        wrong[4][1] = PositionManagerUpdate(TAKER, true);
        wrong[4][2] = PositionManagerUpdate(stranger, true);
        wrong[5] = _updates2(TAKER, true, stranger, true); // a stranger instead of the Giver
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 3e8);
        bytes memory ps = _signPermit(borrowerKey, p);

        for (uint256 i; i < wrong.length; i++) {
            SetUserPositionManagers memory m = _managers(borrower);
            m.updates = wrong[i];
            bytes memory ms = _sign(borrowerKey, _managersDigest(m));
            vm.expectRevert(TutelaGuard.WrongPositionManagers.selector);
            vm.prank(borrower);
            guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        }

        // Either order of exactly the Giver and the Taker is accepted, and nothing else becomes a manager.
        SetUserPositionManagers memory ok = _managers(borrower);
        ok.updates = _updates2(TAKER, true, GIVER, true);
        bytes memory okSig = _sign(borrowerKey, _managersDigest(ok));
        vm.prank(borrower);
        guard.setup(ok, okSig, p, ps, 1.15e18, 1.25e18);
        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, GIVER), "Giver approved");
        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, TAKER), "Taker approved");
        assertFalse(ISpokePermits(SPOKE).isPositionManager(borrower, address(guard)), "guard is no manager");
        assertFalse(ISpokePermits(SPOKE).isPositionManager(borrower, stranger), "stranger is no manager");
    }

    function test_caller_mustBeTheBorrower_forSetupSetRuleTopUpAndRevoke() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);

        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        vm.prank(stranger);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        WithdrawPermit memory raise = _permit(borrower, NVDAC_RESERVE, 8e8);
        bytes memory raiseSig = _signPermit(borrowerKey, raise);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);

        vm.startPrank(stranger);
        // setRule acts only on the caller's own rule; the stranger has none.
        vm.expectRevert(TutelaGuard.RuleOff.selector);
        guard.setRule(1.3e18, 1.4e18);
        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        guard.topUp(raise, raiseSig);
        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        guard.revoke(zero, zeroSig);
        vm.stopPrank();

        TutelaGuard.Rule memory rule = guard.ruleOf(borrower);
        assertEq(rule.trigger, 1.15e18, "trigger unchanged");
        assertTrue(rule.active, "rule still on");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 3e8, "allowance cap unchanged");
    }

    function test_setup_permitForAnotherSpender_reverts() public {
        _stageLoan(borrower, 1.5e18);
        SetUserPositionManagers memory m = _managers(borrower);
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 3e8);
        p.spender = stranger;

        vm.expectRevert(TutelaGuard.WrongPermit.selector);
        vm.prank(borrower);
        guard.setup(m, _sign(borrowerKey, _managersDigest(m)), p, _signPermit(borrowerKey, p), 1.15e18, 1.25e18);
    }

    function test_setup_guardedStockMustBeAStock_usdcReverts() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, USDC_RESERVE, 3e6);

        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.NotAStock.selector, USDC_RESERVE));
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
    }

    function test_setup_zeroAllowanceCap_reverts() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 0);

        vm.expectRevert(TutelaGuard.WrongPermit.selector);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
    }

    function test_setup_whileRuleOn_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 5e8);

        vm.expectRevert(TutelaGuard.RuleOn.selector);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
    }

    function test_setup_afterRevoke_canGuardAnotherStock() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        _revokeBorrower();
        _setupBorrower(0, 1e8);
        assertEq(guard.ruleOf(borrower).guardedStock, 0, "guarded stock is AAPLc");
        assertTrue(guard.ruleOf(borrower).active, "rule on");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "old stock cap stays 0");
    }

    function test_setup_contractWallet_eip1271_completesSetup() public {
        (address walletOwner, uint256 ownerKey) = makeAddrAndKey("walletOwner");
        address wallet = address(new SignerWallet(walletOwner));
        _stageLoan(wallet, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(ownerKey, wallet, NVDAC_RESERVE, 3e8);

        vm.prank(wallet);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        assertTrue(ISpokePermits(SPOKE).isPositionManager(wallet, TAKER), "Taker approved");
        assertEq(_allowanceCap(wallet, NVDAC_RESERVE), 3e8, "allowance cap");
        assertTrue(guard.ruleOf(wallet).active, "rule on");
    }

    function test_setup_contractWalletRejectsTheSigner_reverts() public {
        address wallet = address(new SignerWallet(makeAddr("walletOwner")));
        _stageLoan(wallet, 1.5e18);
        (, uint256 otherKey) = makeAddrAndKey("notTheOwner");
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(otherKey, wallet, NVDAC_RESERVE, 3e8);

        vm.expectRevert();
        vm.prank(wallet);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertFalse(guard.ruleOf(wallet).active, "no rule");
    }

    function test_setup_signedByAnotherKey_reverts() public {
        _stageLoan(borrower, 1.5e18);
        (, uint256 otherKey) = makeAddrAndKey("other");
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(otherKey, borrower, NVDAC_RESERVE, 3e8);

        vm.expectRevert();
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "no allowance cap");
    }

    function test_setup_expiredSignatures_revert() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.warp(m.deadline + 1);

        vm.expectRevert();
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertFalse(guard.ruleOf(borrower).active, "no rule");
    }

    function test_setup_reusedSignatures_revert() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        _revokeBorrower();

        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "cap stays revoked");
        assertFalse(guard.ruleOf(borrower).active, "rule stays off");
    }

    /// The managers approval still holds after revoke, but its used signature is still refused.
    function test_setup_reusedManagersSignatureWithANewPermit_reverts() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        _revokeBorrower();
        WithdrawPermit memory fresh = _permit(borrower, NVDAC_RESERVE, 3e8);
        bytes memory freshSig = _signPermit(borrowerKey, fresh);

        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.setup(m, ms, fresh, freshSig, 1.15e18, 1.25e18);
        assertFalse(guard.ruleOf(borrower).active, "rule stays off");
    }

    // ---------------------------------------------------------------- rule bounds

    function test_rule_boundsAtTheEdges_areAccepted() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        vm.startPrank(borrower);
        guard.setRule(1.12e18, 1.17e18);
        assertEq(guard.ruleOf(borrower).trigger, 1.12e18, "lowest trigger, closest target");
        guard.setRule(1.35e18, 1.6e18);
        assertEq(guard.ruleOf(borrower).trigger, 1.35e18, "highest trigger");
        assertEq(guard.ruleOf(borrower).target, 1.6e18, "highest target");
        vm.stopPrank();
    }

    function test_rule_badRules_revert() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        vm.startPrank(borrower);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.BadTrigger.selector, 1.1199e18));
        guard.setRule(1.1199e18, 1.25e18);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.BadTrigger.selector, 1.3501e18));
        guard.setRule(1.3501e18, 1.5e18);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.BadTarget.selector, 1.2e18, 1.2499e18));
        guard.setRule(1.2e18, 1.2499e18);
        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.BadTarget.selector, 1.3e18, 1.6001e18));
        guard.setRule(1.3e18, 1.6001e18);
        vm.stopPrank();
        assertEq(guard.ruleOf(borrower).trigger, 1.15e18, "rule unchanged");
    }

    function test_setup_badRule_reverts() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);

        vm.expectRevert(abi.encodeWithSelector(TutelaGuard.BadTrigger.selector, 1.1e18));
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.1e18, 1.25e18);
    }

    /// forge-config: default.fuzz.runs = 256
    /// forge-config: default.fuzz.seed = "0x6"
    function testFuzz_rule_acceptedExactlyInsideTheBounds(uint256 trigger, uint256 target) public {
        trigger = bound(trigger, 1.0e18, 1.5e18);
        target = bound(target, 1.0e18, 1.8e18);
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        // Bounds from the spec, written independently of the guard's constants.
        bool valid = trigger >= 1.12e18 && trigger <= 1.35e18 && target >= trigger + 0.05e18 && target <= 1.6e18;

        vm.prank(borrower);
        (bool ok,) = address(guard).call(abi.encodeCall(TutelaGuard.setRule, (trigger, target)));

        assertEq(ok, valid, "accepted exactly inside the bounds");
        TutelaGuard.Rule memory rule = guard.ruleOf(borrower);
        assertEq(rule.trigger, valid ? trigger : 1.15e18, "trigger");
        assertEq(rule.target, valid ? target : 1.25e18, "target");
    }

    function test_rule_triggerAboveCurrentHealthFactor_isAccepted() public {
        _stageLoan(borrower, 1.2e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        vm.prank(borrower);
        guard.setRule(1.3e18, 1.4e18);
        assertLt(ISpoke(SPOKE).getUserAccountData(borrower).healthFactor, 1.3e18, "health factor under trigger");
        assertEq(guard.ruleOf(borrower).trigger, 1.3e18, "trigger above health factor kept");
    }

    function test_rule_setRuleWithNoRuleOn_reverts() public {
        vm.expectRevert(TutelaGuard.RuleOff.selector);
        vm.prank(borrower);
        guard.setRule(1.15e18, 1.25e18);
    }

    // ---------------------------------------------------------------- stranger

    /// forge-config: default.fuzz.runs = 256
    /// forge-config: default.fuzz.seed = "0x6"
    function testFuzz_stranger_cannotChangeABorrowersSettings(uint256 trigger, uint256 target, uint256 amount) public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory raise = _permit(borrower, NVDAC_RESERVE, bound(amount, 1, 10e8));
        bytes memory raiseSig = _signPermit(borrowerKey, raise);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);

        vm.startPrank(stranger);
        (bool ok,) = address(guard).call(abi.encodeCall(TutelaGuard.setRule, (trigger, target)));
        assertFalse(ok, "stranger has no rule to change");
        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        guard.topUp(raise, raiseSig);
        vm.expectRevert(TutelaGuard.NotYourSignature.selector);
        guard.revoke(zero, zeroSig);
        vm.stopPrank();

        TutelaGuard.Rule memory rule = guard.ruleOf(borrower);
        assertEq(rule.trigger, 1.15e18, "trigger");
        assertEq(rule.target, 1.25e18, "target");
        assertTrue(rule.active, "rule on");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 3e8, "allowance cap");
    }

    // ---------------------------------------------------------------- top-up

    function test_topUp_onePermitOneTransaction_raisesTheAllowanceCap() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 8e8);

        vm.prank(borrower);
        guard.topUp(p, _signPermit(borrowerKey, p));

        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 8e8, "allowance cap raised");
        assertTrue(guard.ruleOf(borrower).active, "rule still on");
    }

    function test_topUp_reusedPermitWhileItsCapHolds_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 8e8);
        bytes memory sig = _signPermit(borrowerKey, p);
        vm.prank(borrower);
        guard.topUp(p, sig);

        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.topUp(p, sig);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 8e8, "cap unchanged");
    }

    function test_revoke_reusedPermit_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);
        vm.prank(borrower);
        guard.revoke(zero, zeroSig);

        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.revoke(zero, zeroSig);
    }

    /// A used permit is refused once the cap it set has changed. (Sent again while its cap still holds, it
    /// is refused too: see the test above.)
    function test_topUp_reusedPermitAfterTheCapChanged_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory first = _permit(borrower, NVDAC_RESERVE, 8e8);
        bytes memory firstSig = _signPermit(borrowerKey, first);
        vm.prank(borrower);
        guard.topUp(first, firstSig);
        WithdrawPermit memory second = _permit(borrower, NVDAC_RESERVE, 5e8);
        bytes memory secondSig = _signPermit(borrowerKey, second);
        vm.prank(borrower);
        guard.topUp(second, secondSig);

        vm.expectRevert();
        vm.prank(borrower);
        guard.topUp(first, firstSig);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 5e8, "cap stays at the newest permit");
    }

    function test_topUp_permitForAnotherStock_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory p = _permit(borrower, 0, 8e8);

        vm.expectRevert(TutelaGuard.WrongPermit.selector);
        vm.prank(borrower);
        guard.topUp(p, _signPermit(borrowerKey, p));
    }

    function test_topUp_withRuleOff_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        _revokeBorrower();
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 8e8);

        vm.expectRevert(TutelaGuard.RuleOff.selector);
        vm.prank(borrower);
        guard.topUp(p, _signPermit(borrowerKey, p));
    }

    // ---------------------------------------------------------------- revoke

    function test_revoke_oneSignatureOneTransaction_zeroesCapAndTurnsRuleOff() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);

        _revokeBorrower();

        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "allowance cap 0");
        assertFalse(guard.ruleOf(borrower).active, "rule off");
        // Aave itself now refuses a withdraw by the guard.
        vm.expectRevert();
        vm.prank(address(guard));
        ITakerUse(TAKER).withdrawOnBehalfOf(SPOKE, NVDAC_RESERVE, 1, borrower);
    }

    function test_revoke_leavesAnotherAppsGiverAndTakerUseWorking() public {
        _stageLoan(borrower, 1.5e18);
        address otherApp = makeAddr("otherApp");
        _setupBorrower(NVDAC_RESERVE, 3e8);
        vm.prank(borrower);
        ITakerUse(TAKER).approveWithdraw(SPOKE, NVDAC_RESERVE, otherApp, 1e8);

        _revokeBorrower();

        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, GIVER), "Giver still approved");
        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, TAKER), "Taker still approved");
        uint256 debtBefore = ISpokeDebt(SPOKE).getUserTotalDebt(USDC_RESERVE, borrower);
        vm.prank(MORPHO);
        assertTrue(IERC20Min(USDC).transfer(otherApp, 5e6), "USDC funding");
        vm.startPrank(otherApp);
        ITakerUse(TAKER).withdrawOnBehalfOf(SPOKE, NVDAC_RESERVE, 1e8, borrower);
        IERC20Min(USDC).approve(GIVER, 5e6);
        IGiverUse(GIVER).repayOnBehalfOf(SPOKE, USDC_RESERVE, 5e6, borrower);
        vm.stopPrank();
        assertEq(NVDAC.balanceOf(otherApp), 1e8, "other app's Taker withdraw works");
        assertApproxEqAbs(
            ISpokeDebt(SPOKE).getUserTotalDebt(USDC_RESERVE, borrower),
            debtBefore - 5e6,
            2,
            "other app's Giver repay works"
        );
    }

    function test_revoke_permitWithNonZeroAmount_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 1);

        vm.expectRevert(TutelaGuard.WrongPermit.selector);
        vm.prank(borrower);
        guard.revoke(p, _signPermit(borrowerKey, p));
    }

    function test_revoke_contractWallet_eip1271() public {
        (address walletOwner, uint256 ownerKey) = makeAddrAndKey("walletOwner");
        address wallet = address(new SignerWallet(walletOwner));
        _stageLoan(wallet, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(ownerKey, wallet, NVDAC_RESERVE, 3e8);
        vm.prank(wallet);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        WithdrawPermit memory zero = _permit(wallet, NVDAC_RESERVE, 0);
        vm.prank(wallet);
        guard.revoke(zero, _signPermit(ownerKey, zero));
        assertEq(_allowanceCap(wallet, NVDAC_RESERVE), 0, "allowance cap 0");
        assertFalse(guard.ruleOf(wallet).active, "rule off");
    }

    // ---------------------------------------------------------------- front-run of a signature

    // Aave's signed calls are public: anyone who sees a borrower's signature can send it to Aave first. The
    // borrower's own call through the guard must still complete.

    function test_frontRun_revokePermitSentToAaveFirst_revokeStillTurnsRuleOff() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);
        vm.prank(stranger);
        ITakerPermits(TAKER).approveWithdrawWithSig(zero, zeroSig);

        vm.prank(borrower);
        guard.revoke(zero, zeroSig);

        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 0, "allowance cap 0");
        assertFalse(guard.ruleOf(borrower).active, "rule off");
        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.revoke(zero, zeroSig);
        _setupBorrower(0, 1e8);
        assertTrue(guard.ruleOf(borrower).active, "setup again works");
    }

    function test_frontRun_managersSignatureSentToAaveFirst_setupStillCompletes() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.prank(stranger);
        ISpokePermits(SPOKE).setUserPositionManagersWithSig(m, ms);

        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 3e8, "allowance cap");
        assertTrue(guard.ruleOf(borrower).active, "rule on");
    }

    function test_frontRun_withdrawPermitSentToAaveFirst_setupStillCompletes() public {
        _stageLoan(borrower, 1.5e18);
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.prank(stranger);
        ITakerPermits(TAKER).approveWithdrawWithSig(p, ps);

        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);

        assertTrue(ISpokePermits(SPOKE).isPositionManager(borrower, TAKER), "Taker approved");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 3e8, "allowance cap");
        assertTrue(guard.ruleOf(borrower).active, "rule on");
    }

    function test_frontRun_topUpPermitSentToAaveFirst_topUpStillCompletes() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 8e8);
        bytes memory sig = _signPermit(borrowerKey, p);
        vm.prank(stranger);
        ITakerPermits(TAKER).approveWithdrawWithSig(p, sig);

        vm.prank(borrower);
        guard.topUp(p, sig);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 8e8, "allowance cap raised");

        // The borrower's call passes once; the same signature again is refused.
        vm.expectRevert(TutelaGuard.SignatureUsed.selector);
        vm.prank(borrower);
        guard.topUp(p, sig);
    }

    /// A failed signature with the wrong state left behind still reverts with Aave's own error.
    function test_frontRun_otherPermitUsedTheNonce_revokeReverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);
        WithdrawPermit memory raise = _permit(borrower, NVDAC_RESERVE, 8e8); // same nonce as `zero`
        bytes memory raiseSig = _signPermit(borrowerKey, raise);
        vm.prank(borrower);
        guard.topUp(raise, raiseSig);

        vm.expectRevert();
        vm.prank(borrower);
        guard.revoke(zero, zeroSig);
        assertTrue(guard.ruleOf(borrower).active, "rule stays on: the cap is not 0");
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 8e8, "cap unchanged");
    }

    // ---------------------------------------------------------------- refused signature, state already holds

    // A signature Aave refuses (expired or not the borrower's) must revert even when the state it asks for
    // already holds, and must not use up the nonce: the borrower's next fresh signature on that key works.

    bytes constant JUNK_SIGNATURE =
        hex"0000000000000000000000000000000000000000000000000000000000000001000000000000000000000000000000000000000000000000000000000000000101";

    /// Aave's keyed nonce: nonces(owner, key) reads key << 64 plus the count used on that key, so a nonce is
    /// used when nonces(owner, nonce >> 64) is above it.
    function test_keyedNonce_readsKeyShiftedPlusCount() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        assertEq(ITakerPermits(TAKER).nonces(borrower, 0), 1, "key 0: one permit used");
        assertEq(ISpokePermits(SPOKE).nonces(borrower, 0), 1, "spoke key 0: one signature used");
        assertEq(ITakerPermits(TAKER).nonces(borrower, 1), uint256(1) << 64, "key 1: none used");

        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 5e8);
        p.nonce = uint256(1) << 64;
        bytes memory sig = _signPermit(borrowerKey, p);
        ITakerPermits(TAKER).approveWithdrawWithSig(p, sig);
        assertEq(ITakerPermits(TAKER).nonces(borrower, 1), (uint256(1) << 64) + 1, "key 1: one used");
    }

    function test_refused_expiredTopUpEqualToCap_revertsAndNextRevokeWorks() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory late = _permit(borrower, NVDAC_RESERVE, 3e8);
        bytes memory lateSig = _signPermit(borrowerKey, late);
        vm.warp(late.deadline + 1);

        vm.expectRevert();
        vm.prank(borrower);
        guard.topUp(late, lateSig);

        _revokeBorrower();
        assertFalse(guard.ruleOf(borrower).active, "fresh revoke on the same nonce works");
    }

    function test_refused_forgedPermitOnTheNextNonce_revertsAndTheRealPermitWorks() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory real = _permit(borrower, NVDAC_RESERVE, 8e8);
        bytes memory realSig = _signPermit(borrowerKey, real);
        WithdrawPermit memory forged = _permit(borrower, NVDAC_RESERVE, 3e8); // the same nonce; amount equals the cap

        vm.expectRevert();
        vm.prank(borrower);
        guard.topUp(forged, JUNK_SIGNATURE);

        vm.prank(borrower);
        guard.topUp(real, realSig);
        assertEq(_allowanceCap(borrower, NVDAC_RESERVE), 8e8, "real top-up works");
    }

    function test_refused_expiredManagersSignatureAfterRevoke_revertsAndFreshSetupWorks() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        _revokeBorrower();
        // Giver and Taker are still approved, so the state the managers signature asks for holds.
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.warp(m.deadline + 1);
        WithdrawPermit memory p2 = _permit(borrower, NVDAC_RESERVE, 3e8);
        bytes memory ps2 = _signPermit(borrowerKey, p2);

        vm.expectRevert();
        vm.prank(borrower);
        guard.setup(m, ms, p2, ps2, 1.15e18, 1.25e18);
        assertFalse(guard.ruleOf(borrower).active, "rule stays off");

        (m, ms, p, ps) = _setupSignatures(borrowerKey, borrower, NVDAC_RESERVE, 3e8);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
        assertTrue(guard.ruleOf(borrower).active, "fresh setup on the same nonces works");
    }

    function test_refused_junkManagersSignatureOnAnUnusedNonce_reverts() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        _revokeBorrower();
        SetUserPositionManagers memory m = _managers(borrower);
        m.nonce = 777;
        m.deadline = block.timestamp - 1;
        WithdrawPermit memory p = _permit(borrower, NVDAC_RESERVE, 3e8);
        bytes memory ps = _signPermit(borrowerKey, p);

        vm.expectRevert();
        vm.prank(borrower);
        guard.setup(m, JUNK_SIGNATURE, p, ps, 1.15e18, 1.25e18);
    }

    function test_refused_junkRevokeWhenCapIsAlreadyZero_revertsAndRealRevokeWorks() public {
        _stageLoan(borrower, 1.5e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);
        WithdrawPermit memory zero = _permit(borrower, NVDAC_RESERVE, 0);
        bytes memory zeroSig = _signPermit(borrowerKey, zero);
        vm.prank(stranger);
        ITakerPermits(TAKER).approveWithdrawWithSig(zero, zeroSig);
        WithdrawPermit memory junk = _permit(borrower, NVDAC_RESERVE, 0); // the next, unused nonce

        vm.expectRevert();
        vm.prank(borrower);
        guard.revoke(junk, JUNK_SIGNATURE);
        assertTrue(guard.ruleOf(borrower).active, "rule still on");

        vm.prank(borrower);
        guard.revoke(zero, zeroSig);
        assertFalse(guard.ruleOf(borrower).active, "the front-run revoke still turns the rule off");
    }

    // ---------------------------------------------------------------- events

    function test_events_setupRuleChangeAndRevoke_arePublic() public {
        _stageLoan(borrower, 1.5e18);
        vm.expectEmit(address(guard));
        emit RuleSet(borrower, NVDAC_RESERVE, 1.15e18, 1.25e18);
        _setupBorrower(NVDAC_RESERVE, 3e8);

        vm.expectEmit(address(guard));
        emit RuleSet(borrower, NVDAC_RESERVE, 1.2e18, 1.3e18);
        vm.prank(borrower);
        guard.setRule(1.2e18, 1.3e18);

        vm.expectEmit(address(guard));
        emit Revoked(borrower, NVDAC_RESERVE);
        _revokeBorrower();
    }

    // ---------------------------------------------------------------- owner

    function test_owner_transfer_needsTheNewOwnerToAccept() public {
        address newOwner = makeAddr("newOwner");
        vm.prank(deployer);
        guard.transferOwnership(newOwner);
        assertEq(guard.owner(), deployer, "owner unchanged until accept");
        assertEq(guard.pendingOwner(), newOwner, "pending owner");

        vm.expectRevert();
        vm.prank(stranger);
        guard.acceptOwnership();

        vm.prank(newOwner);
        guard.acceptOwnership();
        assertEq(guard.owner(), newOwner, "new owner");
    }

    function test_owner_strangerCannotTransfer() public {
        vm.expectRevert();
        vm.prank(stranger);
        guard.transferOwnership(stranger);
        assertEq(guard.owner(), deployer, "owner unchanged");
    }

    function test_owner_renounce_freezesOwnerPowers() public {
        vm.prank(deployer);
        guard.renounceOwnership();
        assertEq(guard.owner(), address(0), "no owner");
        vm.expectRevert();
        vm.prank(deployer);
        guard.transferOwnership(deployer);
        assertEq(guard.owner(), address(0), "still no owner");
    }

    // ---------------------------------------------------------------- helpers

    /// Slice caps for the guard: setup does not use them; every stock gets the same test value.
    function _caps() internal pure returns (uint256[9] memory caps) {
        for (uint256 r; r < 9; r++) {
            if (r != USDC_RESERVE) caps[r] = 1_000_000e6;
        }
    }

    function _updates2(address a, bool approveA, address b, bool approveB)
        internal
        pure
        returns (PositionManagerUpdate[] memory u)
    {
        u = new PositionManagerUpdate[](2);
        u[0] = PositionManagerUpdate(a, approveA);
        u[1] = PositionManagerUpdate(b, approveB);
    }

    function _setupBorrower(uint256 reserveId, uint256 cap) internal {
        (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps) =
            _setupSignatures(borrowerKey, borrower, reserveId, cap);
        vm.prank(borrower);
        guard.setup(m, ms, p, ps, 1.15e18, 1.25e18);
    }

    function _revokeBorrower() internal {
        WithdrawPermit memory p = _permit(borrower, guard.ruleOf(borrower).guardedStock, 0);
        vm.prank(borrower);
        guard.revoke(p, _signPermit(borrowerKey, p));
    }

    /// 10 NVDAc as collateral, then a USDC loan sized to the health factor `hf`.
    function _stageLoan(address who, uint256 hf) internal {
        NVDAC.mint(who, 10e8);
        vm.startPrank(who);
        NVDAC.approve(SPOKE, type(uint256).max);
        ISpoke(SPOKE).supply(NVDAC_RESERVE, 10e8, who);
        ISpoke(SPOKE).setUsingAsCollateral(NVDAC_RESERVE, true, who);
        ISpoke(SPOKE).borrow(USDC_RESERVE, 10e6, who);
        // HF x debt is fixed for a given collateral, so a 10 USDC probe sizes the rest.
        uint256 k = ISpoke(SPOKE).getUserAccountData(who).healthFactor * 10e6;
        ISpoke(SPOKE).borrow(USDC_RESERVE, k / hf - 10e6, who);
        vm.stopPrank();
    }

    function _allowanceCap(address who, uint256 reserveId) internal view returns (uint256) {
        return ITakerPermits(TAKER).withdrawAllowance(SPOKE, reserveId, who, address(guard));
    }

    function _managers(address who) internal view returns (SetUserPositionManagers memory m) {
        m.onBehalfOf = who;
        m.updates = new PositionManagerUpdate[](2);
        m.updates[0] = PositionManagerUpdate(GIVER, true);
        m.updates[1] = PositionManagerUpdate(TAKER, true);
        m.nonce = ISpokePermits(SPOKE).nonces(who, 0);
        m.deadline = block.timestamp + 10 minutes;
    }

    function _permit(address who, uint256 reserveId, uint256 amount) internal view returns (WithdrawPermit memory) {
        return WithdrawPermit(
            SPOKE,
            reserveId,
            who,
            address(guard),
            amount,
            ITakerPermits(TAKER).nonces(who, 0),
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

    function _sign(uint256 key, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(key, digest);
        return abi.encodePacked(r, s, v);
    }

    function _signPermit(uint256 key, WithdrawPermit memory p) internal view returns (bytes memory) {
        return _sign(key, _permitDigest(p));
    }

    /// Both setup signatures, signed by `key` for the account `who`.
    function _setupSignatures(uint256 key, address who, uint256 reserveId, uint256 cap)
        internal
        view
        returns (SetUserPositionManagers memory m, bytes memory ms, WithdrawPermit memory p, bytes memory ps)
    {
        m = _managers(who);
        ms = _sign(key, _managersDigest(m));
        p = _permit(who, reserveId, cap);
        ps = _sign(key, _permitDigest(p));
    }
}

/// A contract wallet that accepts a signature from its one owner key (EIP-1271).
contract SignerWallet {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes calldata signature) external view returns (bytes4) {
        (bytes32 r, bytes32 s) = abi.decode(signature[:64], (bytes32, bytes32));
        address signer = ecrecover(hash, uint8(signature[64]), r, s);
        return signer == owner && signer != address(0) ? bytes4(0x1626ba7e) : bytes4(0xffffffff);
    }
}

/// Another app's use of the shared Aave position managers (test-only).
interface ITakerUse {
    function approveWithdraw(address spoke, uint256 reserveId, address spender, uint256 amount) external;
    function withdrawOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}

interface IGiverUse {
    function repayOnBehalfOf(address spoke, uint256 reserveId, uint256 amount, address onBehalfOf)
        external
        returns (uint256, uint256);
}

interface ISpokeDebt {
    function getUserTotalDebt(uint256 reserveId, address user) external view returns (uint256);
}

interface IERC20Min {
    function transfer(address to, uint256 amount) external returns (bool);
    function approve(address spender, uint256 amount) external returns (bool);
}
