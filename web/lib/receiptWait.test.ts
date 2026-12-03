import { describe, expect, it } from "vitest";
import { createPublicClient, custom, type Hex } from "viem";

// The page's receipt wait is viem's waitForTransactionReceipt (flows.ts send). On a fork, a slow receipt answer for a pending hash
// can end after the block that holds the hash was already seen. The wait then needs one more new block number. Anvil mines no block
// without a transaction, so a fork with no timer never makes one: the wait never ends. These tests replay that order of answers.

const hash: Hex = "0x4e6c32348f514a50134af6620000000000000000000000000000000000000001";
const HOLD_MS = 150;
const POLL_MS = 20;

type Fake = { request: (a: { method: string }) => Promise<unknown>; calls: string[] };

/** A chain whose head is block 100. The transaction is mined in block 101, which is visible from 50 ms on.
 *  The first receipt read answers null at once. The second is held for HOLD_MS and then answers null (the slow answer for a pending hash).
 *  Reads after that answer the real receipt. With `timer`, an empty block is mined every 50 ms from 50 ms on. */
function fakeFork(timer: boolean): Fake {
  const t0 = Date.now();
  const age = () => Date.now() - t0;
  const calls: string[] = [];
  let receiptReads = 0;
  const head = () => (age() < 50 ? 100n : 101n + (timer ? BigInt(Math.floor((age() - 50) / 50)) : 0n));
  const tx = (mined: boolean) => ({
    hash, from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266", to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", nonce: "0x0", value: "0x1", input: "0x",
    gas: "0x5208", gasPrice: "0x1", type: "0x0", blockNumber: mined ? "0x65" : null, blockHash: mined ? `0x${"1".repeat(64)}` : null, transactionIndex: mined ? "0x0" : null,
  });
  const receipt = {
    transactionHash: hash, blockNumber: "0x65", blockHash: `0x${"1".repeat(64)}`, transactionIndex: "0x0", from: "0xf39Fd6e51aad88F6F4ce6aB8827279cffFb92266",
    to: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8", cumulativeGasUsed: "0x5208", gasUsed: "0x5208", effectiveGasPrice: "0x1", status: "0x1", logs: [], logsBloom: `0x${"0".repeat(512)}`, type: "0x0",
  };
  return {
    calls,
    async request({ method }) {
      calls.push(method);
      if (method === "eth_blockNumber") return `0x${head().toString(16)}`;
      if (method === "eth_getTransactionByHash") return tx(age() >= HOLD_MS + 100);
      if (method === "eth_getBlockByNumber") return { number: "0x65", hash: `0x${"1".repeat(64)}`, transactions: [] };
      if (method === "eth_getTransactionReceipt") {
        receiptReads += 1;
        if (receiptReads === 1) return null;
        if (receiptReads === 2) { await new Promise((r) => setTimeout(r, HOLD_MS)); return null; }
        return receipt;
      }
      throw new Error(`unexpected ${method}`);
    },
  };
}

const waitOn = (fork: Fake) =>
  createPublicClient({ transport: custom({ request: fork.request as never }), pollingInterval: POLL_MS }).waitForTransactionReceipt({ hash, timeout: 5000 });

describe("the receipt wait after a slow null receipt answer", () => {
  it("never ends on a fork with no block timer (the block was already seen, no new block comes)", async () => {
    const fork = fakeFork(false);
    const outcome = await Promise.race([waitOn(fork).then(() => "receipt"), new Promise((r) => setTimeout(() => r("still waiting"), 1500))]);
    expect(outcome).toBe("still waiting");
    expect(fork.calls.filter((m) => m === "eth_getTransactionReceipt")).toHaveLength(2);
  });

  it("ends within a bound once the fork mines a block on a timer", async () => {
    const fork = fakeFork(true);
    const started = Date.now();
    const r = await waitOn(fork);
    expect(r.status).toBe("success");
    expect(Date.now() - started).toBeLessThan(HOLD_MS + 500);
  });
});
