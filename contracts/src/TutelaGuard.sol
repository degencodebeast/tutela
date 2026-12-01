// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {ISpokePermits, ITakerPermits, SetUserPositionManagers, WithdrawPermit} from "./AavePermits.sol";

/// @notice The Tutela guard: holds each borrower's rule. Not upgradable. It never holds borrow rights and
/// holds no tokens after any call.
///
/// Setup, top-up and revoke submit the borrower's own Aave signatures. The guard checks only that the
/// caller is the borrower and what each signature grants; Aave checks the signature (EIP-1271 for a
/// contract wallet), its nonce and its deadline. The guard sets no maximum deadline; the page asks for a
/// short one.
///
/// Ownership is two-step: a transfer takes effect when the new owner accepts. Renounce leaves no owner, so
/// every owner-only power stops for good.
contract TutelaGuard is Ownable2Step {
    /// The trigger and target are health factors with 18 decimals.
    struct Rule {
        uint256 trigger;
        uint256 target;
        uint256 guardedStock;
        bool active;
    }

    uint256 public constant MIN_TRIGGER = 1.12e18;
    uint256 public constant MAX_TRIGGER = 1.35e18;
    uint256 public constant MIN_TARGET_ABOVE_TRIGGER = 0.05e18;
    uint256 public constant MAX_TARGET = 1.6e18;

    /// Reserve ids on the Coinbase Stocks spoke: 0 to 6 and 8 are stocks, 7 is USDC.
    uint256 private constant USDC_RESERVE = 7;
    uint256 private constant LAST_STOCK_RESERVE = 8;

    ISpokePermits public immutable spoke;
    address public immutable giver;
    ITakerPermits public immutable taker;

    mapping(address borrower => Rule) private _rules;
    /// Aave signatures this guard already processed. An Aave nonce is unique per borrower and per signing
    /// contract (the spoke or the Taker), so the three keys name one signature.
    mapping(address borrower => mapping(address aaveContract => mapping(uint256 nonce => bool))) private _used;

    event RuleSet(address indexed borrower, uint256 guardedStock, uint256 trigger, uint256 target);
    event Revoked(address indexed borrower, uint256 guardedStock);

    error NotYourSignature();
    error WrongPositionManagers();
    error WrongPermit();
    error NotAStock(uint256 reserveId);
    error BadTrigger(uint256 trigger);
    error BadTarget(uint256 trigger, uint256 target);
    error RuleOn();
    error RuleOff();
    error SignatureUsed();

    constructor(address spoke_, address giver_, address taker_, address owner_) Ownable(owner_) {
        spoke = ISpokePermits(spoke_);
        giver = giver_;
        taker = ITakerPermits(taker_);
    }

    function ruleOf(address borrower) external view returns (Rule memory) {
        return _rules[borrower];
    }

    /// Turns the guard on for the caller's loan in one transaction. `managers` approves the Giver and the
    /// Taker as the caller's position managers; `permit` grants the guard a Taker withdraw allowance (the
    /// allowance cap) for the guarded stock. Change the guarded stock by revoke, then setup again.
    function setup(
        SetUserPositionManagers calldata managers,
        bytes calldata managersSignature,
        WithdrawPermit calldata permit,
        bytes calldata permitSignature,
        uint256 trigger,
        uint256 target
    ) external {
        if (managers.onBehalfOf != msg.sender) revert NotYourSignature();
        if (_rules[msg.sender].active) revert RuleOn();
        _checkManagers(managers);
        uint256 stock = permit.reserveId;
        if (stock == USDC_RESERVE || stock > LAST_STOCK_RESERVE) revert NotAStock(stock);
        _checkPermit(permit, stock);
        if (permit.amount == 0) revert WrongPermit();
        _checkRule(trigger, target);

        _approveManagers(managers, managersSignature);
        _approveWithdraw(permit, permitSignature);
        _rules[msg.sender] = Rule(trigger, target, stock, true);
        emit RuleSet(msg.sender, stock, trigger, target);
    }

    /// Changes the trigger and target of the caller's rule.
    function setRule(uint256 trigger, uint256 target) external {
        Rule storage rule = _rules[msg.sender];
        if (!rule.active) revert RuleOff();
        _checkRule(trigger, target);
        rule.trigger = trigger;
        rule.target = target;
        emit RuleSet(msg.sender, rule.guardedStock, trigger, target);
    }

    /// Sets a new allowance cap for the guarded stock from one Taker withdraw permit.
    function topUp(WithdrawPermit calldata permit, bytes calldata permitSignature) external {
        Rule storage rule = _rules[msg.sender];
        _checkPermit(permit, rule.guardedStock);
        if (!rule.active) revert RuleOff();
        if (permit.amount == 0) revert WrongPermit();
        _approveWithdraw(permit, permitSignature);
    }

    /// Sets the allowance cap to 0 from one Taker withdraw permit for 0, and turns the rule off. The
    /// borrower's Giver and Taker approvals stay: other apps may use those shared Aave contracts.
    function revoke(WithdrawPermit calldata permit, bytes calldata permitSignature) external {
        Rule storage rule = _rules[msg.sender];
        _checkPermit(permit, rule.guardedStock);
        if (permit.amount != 0) revert WrongPermit();
        _approveWithdraw(permit, permitSignature);
        rule.active = false;
        emit Revoked(msg.sender, rule.guardedStock);
    }

    /// Aave's signed calls are public, so anyone who sees a signature can send it to Aave first and use up its
    /// nonce. When Aave refuses a signature this guard has not processed before, the call still succeeds only
    /// if Aave already used that signature's nonce and the state it asks for holds. Otherwise (for example an
    /// expired or forged signature) Aave's error is passed on, the whole call reverts and the nonce stays free.
    /// The checks before this call keep the signature the caller's own.
    function _approveManagers(SetUserPositionManagers calldata managers, bytes calldata signature) private {
        _markUsed(address(spoke), managers.nonce);
        try spoke.setUserPositionManagersWithSig(managers, signature) {}
        catch (bytes memory reason) {
            bool done = _nonceUsed(spoke.nonces(msg.sender, uint192(managers.nonce >> 64)), managers.nonce)
                && spoke.isPositionManager(msg.sender, giver) && spoke.isPositionManager(msg.sender, address(taker));
            if (!done) _revertWith(reason);
        }
    }

    /// As `_approveManagers`, for a Taker withdraw permit: Aave used its nonce and the allowance cap equals the
    /// permit's amount.
    function _approveWithdraw(WithdrawPermit calldata permit, bytes calldata signature) private {
        _markUsed(address(taker), permit.nonce);
        try taker.approveWithdrawWithSig(permit, signature) {}
        catch (bytes memory reason) {
            bool done = _nonceUsed(taker.nonces(msg.sender, uint192(permit.nonce >> 64)), permit.nonce)
                && taker.withdrawAllowance(address(spoke), permit.reserveId, msg.sender, address(this)) == permit.amount;
            if (!done) _revertWith(reason);
        }
    }

    /// Aave's keyed nonce: `nonces(owner, key)` reads key << 64 plus the count used on that key, and a
    /// signature's nonce carries its key in the top 192 bits. So Aave used `nonce` when the read is above it.
    function _nonceUsed(uint256 nextNonce, uint256 nonce) private pure returns (bool) {
        return nextNonce > nonce;
    }

    /// A signature is processed once: sent again through the guard, it reverts, even when the state it asks
    /// for still holds.
    function _markUsed(address aaveContract, uint256 nonce) private {
        if (_used[msg.sender][aaveContract][nonce]) revert SignatureUsed();
        _used[msg.sender][aaveContract][nonce] = true;
    }

    function _revertWith(bytes memory reason) private pure {
        assembly ("memory-safe") {
            revert(add(reason, 32), mload(reason))
        }
    }

    /// The managers signature must approve exactly the Giver and the Taker, so it can never give the guard
    /// or anyone else borrow rights.
    function _checkManagers(SetUserPositionManagers calldata managers) private view {
        if (managers.updates.length != 2) revert WrongPositionManagers();
        address first = managers.updates[0].positionManager;
        address second = managers.updates[1].positionManager;
        bool giverAndTaker =
            (first == giver && second == address(taker)) || (first == address(taker) && second == giver);
        if (!giverAndTaker || !managers.updates[0].approve || !managers.updates[1].approve) {
            revert WrongPositionManagers();
        }
    }

    /// The permit must be the caller's own, on this spoke, for the given stock, and name the guard.
    function _checkPermit(WithdrawPermit calldata permit, uint256 stock) private view {
        if (permit.owner != msg.sender) revert NotYourSignature();
        if (permit.spoke != address(spoke) || permit.spender != address(this) || permit.reserveId != stock) {
            revert WrongPermit();
        }
    }

    function _checkRule(uint256 trigger, uint256 target) private pure {
        if (trigger < MIN_TRIGGER || trigger > MAX_TRIGGER) revert BadTrigger(trigger);
        if (target < trigger + MIN_TARGET_ABOVE_TRIGGER || target > MAX_TARGET) revert BadTarget(trigger, target);
    }
}
