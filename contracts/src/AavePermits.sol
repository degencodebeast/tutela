// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

/// @notice The signed Aave V4 calls the guard submits for a borrower, and the reads that check them.
/// Formats from Aave's verified source on Base: the spoke's EIP-712 domain is ("Spoke", "1") and the
/// TakerPositionManager's is ("TakerPositionManager", "1"). Nonces are keyed; Aave checks each signature
/// (EIP-1271 for a contract wallet), its nonce and its deadline.
struct PositionManagerUpdate {
    address positionManager;
    bool approve;
}

/// Signature 1 of setup: the borrower approves position managers on the spoke.
struct SetUserPositionManagers {
    address onBehalfOf;
    PositionManagerUpdate[] updates;
    uint256 nonce;
    uint256 deadline;
}

/// Signature 2 of setup, and the signature of a top-up or a revoke: a Taker withdraw allowance.
struct WithdrawPermit {
    address spoke;
    uint256 reserveId;
    address owner;
    address spender;
    uint256 amount;
    uint256 nonce;
    uint256 deadline;
}

interface ISpokePermits {
    function setUserPositionManagersWithSig(SetUserPositionManagers calldata params, bytes calldata signature) external;
    function isPositionManager(address user, address positionManager) external view returns (bool);
    function nonces(address owner, uint192 key) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}

interface ITakerPermits {
    function approveWithdrawWithSig(WithdrawPermit calldata params, bytes calldata signature) external;
    function withdrawAllowance(address spoke, uint256 reserveId, address owner, address spender)
        external
        view
        returns (uint256);
    function nonces(address owner, uint192 key) external view returns (uint256);
    function DOMAIN_SEPARATOR() external view returns (bytes32);
}
