// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ISpoke} from "./ISpoke.sol";

/// @notice Walking-skeleton stand-in for the Tutela guard. Protect only reads the loan's health factor from
/// the spoke and emits a stub receipt; it moves no tokens and holds no rights. The real guard replaces it.
contract GuardStub {
    /// The default trigger from the spec. The real guard stores a trigger per borrower.
    uint256 public constant TRIGGER = 1.15e18;

    ISpoke public immutable spoke;

    event StubReceipt(address indexed borrower, address indexed caller, uint256 healthFactor);

    error NoLoan(address borrower);
    error HealthAboveTrigger(uint256 healthFactor, uint256 trigger);

    constructor(ISpoke spoke_) {
        spoke = spoke_;
    }

    /// @param borrower The loan to protect.
    /// The second input is the zero-tip flag of the real protect; the stub pays no tip and ignores it.
    function protect(address borrower, bool) external {
        ISpoke.UserAccountData memory data = spoke.getUserAccountData(borrower);
        if (data.borrowCount == 0) revert NoLoan(borrower);
        if (data.healthFactor >= TRIGGER) revert HealthAboveTrigger(data.healthFactor, TRIGGER);
        emit StubReceipt(borrower, msg.sender, data.healthFactor);
    }
}
