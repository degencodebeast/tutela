import { describe, expect, it } from "vitest";
import { encodeAbiParameters, hashTypedData, keccak256, toHex, concatHex, type Hex } from "viem";
import { managersTypedData, withdrawPermitTypedData } from "./permits";

const spoke = "0x17905Db0e4A3514467539956c084180616AE7B8D" as const;
const taker = "0x8481204E528735aF2F3391AD98f36E757A56D695" as const;
const giver = "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08" as const;
const guard = "0x361bB3AB969F78934f25F9F2C9954efcBcb8F73F" as const;
const user = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;

// The type strings are the ones the contract tests hash (TutelaGuardSetup.t.sol), copied here on purpose.
const SET_MANAGERS_TYPEHASH = keccak256(
  toHex("SetUserPositionManagers(address onBehalfOf,PositionManagerUpdate[] updates,uint256 nonce,uint256 deadline)PositionManagerUpdate(address positionManager,bool approve)"),
);
const UPDATE_TYPEHASH = keccak256(toHex("PositionManagerUpdate(address positionManager,bool approve)"));
const PERMIT_TYPEHASH = keccak256(
  toHex("WithdrawPermit(address spoke,uint256 reserveId,address owner,address spender,uint256 amount,uint256 nonce,uint256 deadline)"),
);
const DOMAIN_TYPEHASH = keccak256(toHex("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"));

function domainSeparator(name: string, verifyingContract: Hex): Hex {
  return keccak256(
    encodeAbiParameters(
      [{ type: "bytes32" }, { type: "bytes32" }, { type: "bytes32" }, { type: "uint256" }, { type: "address" }],
      [DOMAIN_TYPEHASH, keccak256(toHex(name)), keccak256(toHex("1")), 8453n, verifyingContract],
    ),
  );
}

const digest = (domain: Hex, structHash: Hex): Hex => keccak256(concatHex(["0x1901", domain, structHash]));

describe("managersTypedData", () => {
  it("approves exactly the Giver and the Taker and hashes like the contract's own test", () => {
    const td = managersTypedData({ chainId: 8453, spoke, user, giver, taker, nonce: 5n, deadline: 1_900_000_000n });
    expect(td.message.updates).toEqual([
      { positionManager: giver, approve: true },
      { positionManager: taker, approve: true },
    ]);
    const updates = td.message.updates.map((u) =>
      keccak256(encodeAbiParameters([{ type: "bytes32" }, { type: "address" }, { type: "bool" }], [UPDATE_TYPEHASH, u.positionManager, u.approve])),
    );
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "bytes32" }, { type: "uint256" }, { type: "uint256" }],
        [SET_MANAGERS_TYPEHASH, user, keccak256(concatHex(updates)), 5n, 1_900_000_000n],
      ),
    );
    expect(hashTypedData(td)).toBe(digest(domainSeparator("Spoke", spoke), structHash));
  });
});

describe("withdrawPermitTypedData", () => {
  it("names the guard as spender and hashes like the contract's own test", () => {
    const td = withdrawPermitTypedData({ chainId: 8453, taker, spoke, reserveId: 5n, owner: user, spender: guard, amount: 10n * 10n ** 8n, nonce: 7n, deadline: 1_900_000_000n });
    const structHash = keccak256(
      encodeAbiParameters(
        [{ type: "bytes32" }, { type: "address" }, { type: "uint256" }, { type: "address" }, { type: "address" }, { type: "uint256" }, { type: "uint256" }, { type: "uint256" }],
        [PERMIT_TYPEHASH, spoke, 5n, user, guard, 10n * 10n ** 8n, 7n, 1_900_000_000n],
      ),
    );
    expect(hashTypedData(td)).toBe(digest(domainSeparator("TakerPositionManager", taker), structHash));
  });
  it("a revoke is the same permit with amount 0", () => {
    const td = withdrawPermitTypedData({ chainId: 8453, taker, spoke, reserveId: 5n, owner: user, spender: guard, amount: 0n, nonce: 1n, deadline: 2n });
    expect(td.message.amount).toBe(0n);
  });
});
