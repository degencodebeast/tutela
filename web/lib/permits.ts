import type { Address } from "viem";

/**
 * The EIP-712 messages the borrower signs for Aave V4 (formats from Aave's verified source on Base, as the
 * guard contract documents them in AavePermits.sol). The spoke's domain is ("Spoke", "1"); the Taker position
 * manager's is ("TakerPositionManager", "1"). The page signs every permit on nonce key 0 only.
 */

type ManagersInput = {
  chainId: number;
  spoke: Address;
  user: Address;
  giver: Address;
  taker: Address;
  nonce: bigint;
  deadline: bigint;
};

/** Signature 1 of setup: the borrower approves the Giver and the Taker as position managers. Neither can borrow. */
export function managersTypedData(i: ManagersInput) {
  return {
    domain: { name: "Spoke", version: "1", chainId: i.chainId, verifyingContract: i.spoke },
    types: {
      SetUserPositionManagers: [
        { name: "onBehalfOf", type: "address" },
        { name: "updates", type: "PositionManagerUpdate[]" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
      PositionManagerUpdate: [
        { name: "positionManager", type: "address" },
        { name: "approve", type: "bool" },
      ],
    },
    primaryType: "SetUserPositionManagers" as const,
    message: {
      onBehalfOf: i.user,
      updates: [
        { positionManager: i.giver, approve: true },
        { positionManager: i.taker, approve: true },
      ],
      nonce: i.nonce,
      deadline: i.deadline,
    },
  };
}

type PermitInput = {
  chainId: number;
  taker: Address;
  spoke: Address;
  reserveId: bigint;
  owner: Address;
  spender: Address;
  amount: bigint;
  nonce: bigint;
  deadline: bigint;
};

/** Signature 2 of setup, and the signature of a top-up or a revoke (amount 0): a Taker withdraw allowance. */
export function withdrawPermitTypedData(i: PermitInput) {
  return {
    domain: { name: "TakerPositionManager", version: "1", chainId: i.chainId, verifyingContract: i.taker },
    types: {
      WithdrawPermit: [
        { name: "spoke", type: "address" },
        { name: "reserveId", type: "uint256" },
        { name: "owner", type: "address" },
        { name: "spender", type: "address" },
        { name: "amount", type: "uint256" },
        { name: "nonce", type: "uint256" },
        { name: "deadline", type: "uint256" },
      ],
    },
    primaryType: "WithdrawPermit" as const,
    message: {
      spoke: i.spoke,
      reserveId: i.reserveId,
      owner: i.owner,
      spender: i.spender,
      amount: i.amount,
      nonce: i.nonce,
      deadline: i.deadline,
    },
  };
}
