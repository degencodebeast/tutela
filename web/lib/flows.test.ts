import { afterEach, describe, expect, it, vi } from "vitest";
import { ChainMismatchError, decodeFunctionData, parseAbi, toFunctionSelector, toHex, type Hex } from "viem";
import { builderCodeSuffix, endsWithSuffix } from "./builderCode";
import { checkWallet, describeFailure, sendBorrow, sendDeposit, tokenBalance, NotReadyError, guardAbi, isRejection, reasonOf, receiptResult, sendRepay, sendRevoke, sendSetRule, sendSetup, sendTopUp, sendWithdraw, signManagers, signPermit, type Eip1193, type Wallet } from "./flows";
import { parseGuardView } from "./guardView";

const account = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const suffix = builderCodeSuffix("bc_tutela_test");

const view = parseGuardView({
  address: account, mode: "fork", label: "Replay on a copy of Base", hasLoan: true, healthFactor: "1.20", chainId: 8453,
  guard: "0x7679D40aA37eB000AAbAED470DB7ba59334Fd594", spoke: "0x17905Db0e4A3514467539956c084180616AE7B8D",
  giver: "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08", taker: "0x8481204E528735aF2F3391AD98f36E757A56D695",
  usdcToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  rule: { active: false, trigger: "0.00", target: "0.00", stockReserveId: 0, stockSymbol: "AAPLc" },
  approvals: { giver: false, taker: false }, allowanceLeft: "0", supplied: "0", minSlice: "0", debtUnits: "1000000000", holdings: [],
  status: { kind: "off" },
  limits: { minTriggerWad: "1130000000000000000", maxTriggerWad: "1360000000000000000", minTargetGapWad: "60000000000000000", maxTargetWad: "1610000000000000000" },
});

type Sent = { to: string; data: Hex };

const STATUS_SELECTOR = toFunctionSelector("getUserReserveStatus(uint256,address)");
const SUPPLIED_SELECTOR = toFunctionSelector("getUserSuppliedAssets(uint256,address)");
const SUPPLY_SELECTOR = toFunctionSelector("supply(uint256,uint256,address)");
const SWITCH_SELECTOR = toFunctionSelector("setUsingAsCollateral(uint256,bool,address)");
const writeAbi = parseAbi([
  "function borrow(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function supply(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)",
  "function setUsingAsCollateral(uint256 reserveId, bool usingAsCollateral, address onBehalfOf)",
]);

/** A wallet that answers like a chain at time 1,000,000 with nonce 3 on key 0, and records what it was asked. */
function fakeWallet(opts: { missingReceipts?: number; clock?: number; code?: Hex; usdcAllowance?: bigint; usingAsCollateral?: boolean; supplied?: bigint; signError?: unknown; callError?: boolean } = {}) {
  const sent: Sent[] = [];
  const signed: unknown[] = [];
  // What the wallet reports now. Tests change it in the middle of a flow, as a user switching network would.
  let missing = opts.missingReceipts ?? 0;
  let blocks = 0;
  const live = {
    chain: "0x2105" as Hex,
    account: account as string,
    afterSend: undefined as undefined | (() => void),
    // The stock supplied to the spoke: a supply write adds its amount, as the chain does.
    supplied: opts.supplied ?? 0n,
    // The next collateral switch is refused, as a user rejecting it in the wallet would.
    rejectSwitch: false,
    // What the node says about a sent transaction.
    receiptError: false,
    // The user cancelled the sent transaction in the wallet: an empty one with the same nonce was mined in its place.
    cancelled: false,
    status: "0x1" as Hex,
    // What the wallet answers to a send, in place of a hash.
    sendError: null as unknown,
    collateral: opts.usingAsCollateral ?? false,
  };
  const word = (n: bigint): Hex => toHex(n, { size: 32 });
  const pendingTx = (hash: Hex, to: string = account) => ({ hash, nonce: "0x1", blockHash: null, blockNumber: null, transactionIndex: null, from: account, to, value: "0x0", gas: "0x1", input: "0x", type: "0x2", gasPrice: "0x1", maxFeePerGas: "0x1", maxPriorityFeePerGas: "0x1", chainId: "0x2105", v: "0x0", r: word(1n), s: word(1n), yParity: "0x0", accessList: [] });
  const provider: Eip1193 = {
    async request({ method, params }) {
      const p = (params ?? []) as unknown[];
      switch (method) {
        case "eth_getCode":
          return opts.code ?? "0x";
        case "eth_getBlockByNumber":
          return { number: "0x1", timestamp: toHex(1_000_000), hash: word(1n), parentHash: word(0n), nonce: "0x0", gasLimit: "0x1", gasUsed: "0x0", miner: account, extraData: "0x", transactions: live.cancelled ? [pendingTx(word(9n))] : [], uncles: [], difficulty: "0x0", totalDifficulty: "0x0", sha3Uncles: word(0n), stateRoot: word(0n), receiptsRoot: word(0n), transactionsRoot: word(0n), logsBloom: "0x", size: "0x1", mixHash: word(0n) };
        case "eth_call": {
          if (opts.callError) throw new Error("execution reverted");
          const call = p[0] as { data: Hex };
          if (call.data.startsWith("0x1626ba7e")) return `0x${"ff".repeat(32)}`;
          if (call.data.startsWith("0xdd62ed3e")) return word(opts.usdcAllowance ?? 0n); // allowance
          if (call.data.startsWith(STATUS_SELECTOR)) return `0x${word(live.collateral ? 1n : 0n).slice(2)}${word(0n).slice(2)}`; // getUserReserveStatus
          if (call.data.startsWith(SUPPLIED_SELECTOR)) return word(live.supplied); // getUserSuppliedAssets
          if (call.data.startsWith("0x70a08231")) return word(5n * 10n ** 9n); // balanceOf
          return word(3n); // nonces(owner, key)
        }
        case "eth_signTypedData_v4": {
          if (opts.signError) throw opts.signError;
          signed.push(JSON.parse(p[1] as string));
          return `0x${"ab".repeat(65)}`;
        }
        case "eth_sendTransaction": {
          const data = (p[0] as Sent).data;
          if (live.rejectSwitch && data.startsWith(SWITCH_SELECTOR)) {
            live.rejectSwitch = false;
            throw Object.assign(new Error("User rejected the request."), { code: 4001 });
          }
          if (live.sendError) throw live.sendError;
          sent.push(p[0] as Sent);
          if (data.startsWith(SUPPLY_SELECTOR)) live.supplied += BigInt(`0x${data.slice(10 + 64, 10 + 128)}`);
          if (data.startsWith(SWITCH_SELECTOR)) live.collateral = true;
          live.afterSend?.();
          return word(BigInt(sent.length));
        }
        case "eth_getTransactionReceipt":
          if (live.cancelled && p[0] !== word(9n)) return null;
          if (live.receiptError) throw new Error("the node does not answer");
          if (missing > 0) {
            missing -= 1;
            return null;
          }
          return { status: live.status, transactionHash: word(1n), blockNumber: "0x2", blockHash: word(2n), transactionIndex: "0x0", from: account, to: account, cumulativeGasUsed: "0x1", gasUsed: "0x1", effectiveGasPrice: "0x1", logs: [], logsBloom: "0x", type: "0x2", contractAddress: null };
        case "eth_blockNumber":
          return toHex(2 + blocks++); // a new block on every poll, as Base makes one every 0.2 s
        case "eth_getTransactionByHash":
          return pendingTx(word(1n), view.spoke);
        case "eth_chainId":
          return live.chain;
        case "eth_accounts":
          return [live.account];
        default:
          throw new Error(`fake wallet: unexpected ${method}`);
      }
    },
  };
  const wallet: Wallet = { provider, account, view, suffix, nowSeconds: () => opts.clock ?? 500 };
  return { wallet, sent, signed, live };
}

describe("a guard error name in a wallet message", () => {
  it("is replaced by plain words in what the page shows for a failed call", () => {
    const err = Object.assign(new Error("long trace"), { shortMessage: "The contract function reverted with custom error 'RuleOff()'" });
    expect(reasonOf(err)).toBe("The guard is off for this loan, so protect cannot run.");
    const out = describeFailure(err);
    expect(out.text).toBe("The transaction failed: The guard is off for this loan, so protect cannot run.");
  });
});

describe("setup: two signatures and one transaction", () => {
  it("signs the managers then the permit on nonce key 0, and sends one setup call that ends with the Builder Code", async () => {
    const { wallet, sent, signed } = fakeWallet();
    const managers = await signManagers(wallet);
    const permit = await signPermit(wallet, 5, 10n * 10n ** 8n);
    await sendSetup(wallet, { managers, permit, trigger: 1_150_000_000_000_000_000n, target: 1_250_000_000_000_000_000n });

    expect(signed).toHaveLength(2);
    expect(sent).toHaveLength(1);
    const tx = sent[0]!;
    expect(tx.to.toLowerCase()).toBe(view.guard.toLowerCase());
    expect(endsWithSuffix(tx.data, suffix)).toBe(true);

    const decoded = decodeFunctionData({ abi: guardAbi, data: tx.data });
    expect(decoded.functionName).toBe("setup");
    const [m, , p, , trigger, target] = decoded.args as readonly [{ nonce: bigint; deadline: bigint; onBehalfOf: string; updates: readonly { positionManager: string }[] }, Hex, { spender: string; amount: bigint; reserveId: bigint; nonce: bigint; owner: string }, Hex, bigint, bigint];
    expect(m.nonce).toBe(3n);
    expect(m.deadline).toBe(1_000_000n + 1800n);
    expect(m.onBehalfOf).toBe(account);
    expect(m.updates.map((u) => u.positionManager.toLowerCase())).toEqual([view.giver.toLowerCase(), view.taker.toLowerCase()]);
    expect(p.spender.toLowerCase()).toBe(view.guard.toLowerCase());
    expect(p.owner).toBe(account);
    expect(p.amount).toBe(10n * 10n ** 8n);
    expect(p.reserveId).toBe(5n);
    expect(trigger).toBe(1_150_000_000_000_000_000n);
    expect(target).toBe(1_250_000_000_000_000_000n);
  });
});

describe("deadline", () => {
  it("is the later of the chain time and this computer's time, plus 30 minutes", async () => {
    const late = fakeWallet({ clock: 5_000_000 });
    expect((await signManagers(late.wallet)).managers.deadline).toBe(5_000_000n + 1800n);
    const early = fakeWallet({ clock: 5 });
    expect((await signPermit(early.wallet, 5, 1n)).permit.deadline).toBe(1_000_000n + 1800n);
  });
});

describe("top-up, revoke and change rule", () => {
  it("top-up sends one permit; revoke sends the same permit with amount 0; both end with the suffix", async () => {
    const { wallet, sent } = fakeWallet();
    await sendTopUp(wallet, await signPermit(wallet, 5, 7n * 10n ** 8n));
    await sendRevoke(wallet, await signPermit(wallet, 5, 0n));
    expect(sent).toHaveLength(2);
    for (const tx of sent) expect(endsWithSuffix(tx.data, suffix)).toBe(true);
    const topUp = decodeFunctionData({ abi: guardAbi, data: sent[0]!.data });
    const revoke = decodeFunctionData({ abi: guardAbi, data: sent[1]!.data });
    expect(topUp.functionName).toBe("topUp");
    expect((topUp.args![0] as { amount: bigint }).amount).toBe(7n * 10n ** 8n);
    expect(revoke.functionName).toBe("revoke");
    expect((revoke.args![0] as { amount: bigint }).amount).toBe(0n);
    // The guard-off permit names the guard from the loan view (which the server fills from the shared config), not a literal.
    expect((revoke.args![0] as { spender: string }).spender.toLowerCase()).toBe(view.guard.toLowerCase());
  });
  it("change rule is one call with no signature", async () => {
    const { wallet, sent, signed } = fakeWallet();
    await sendSetRule(wallet, 1_200_000_000_000_000_000n, 1_300_000_000_000_000_000n);
    expect(signed).toHaveLength(0);
    expect(sent).toHaveLength(1);
    expect(endsWithSuffix(sent[0]!.data, suffix)).toBe(true);
  });
});

describe("repay and withdraw", () => {
  it("repay approves USDC to the spoke first when the allowance is short, and both writes end with the suffix", async () => {
    const { wallet, sent } = fakeWallet({ usdcAllowance: 0n });
    await sendRepay(wallet, 100_000_000n);
    expect(sent).toHaveLength(2);
    expect(sent[0]!.to.toLowerCase()).toBe(view.usdcToken.toLowerCase());
    expect(sent[1]!.to.toLowerCase()).toBe(view.spoke.toLowerCase());
    for (const tx of sent) expect(endsWithSuffix(tx.data, suffix)).toBe(true);
  });
  it("repay skips the approval when the allowance is enough", async () => {
    const { wallet, sent } = fakeWallet({ usdcAllowance: 10n ** 12n });
    await sendRepay(wallet, 100_000_000n);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to.toLowerCase()).toBe(view.spoke.toLowerCase());
  });
  it("withdraw is one write to the spoke that ends with the suffix", async () => {
    const { wallet, sent } = fakeWallet();
    await sendWithdraw(wallet, 5, 400_000n);
    expect(sent).toHaveLength(1);
    expect(endsWithSuffix(sent[0]!.data, suffix)).toBe(true);
  });
});

describe("deposit and borrow (ticket 20)", () => {
  const nvdac = { reserveId: 5, underlying: "0xb20000000000000000000078ee7ce2fE4908108C" as const };
  it("borrow is one write to the spoke for the USDC reserve and the owner, with distinct values, ending with the suffix", async () => {
    const { wallet, sent } = fakeWallet();
    await sendBorrow(wallet, 25_000_007n);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.to.toLowerCase()).toBe(view.spoke.toLowerCase());
    const decoded = decodeFunctionData({ abi: writeAbi, data: sent[0]!.data });
    expect(decoded.functionName).toBe("borrow");
    expect(decoded.args).toEqual([7n, 25_000_007n, account]);
    expect(endsWithSuffix(sent[0]!.data, suffix)).toBe(true);
  });
  it("the suffix is the one the wallet was given: another code gives another ending", async () => {
    const other = builderCodeSuffix("bc_other");
    const { wallet, sent } = fakeWallet();
    await sendBorrow({ ...wallet, suffix: other }, 1n);
    expect(endsWithSuffix(sent[0]!.data, other)).toBe(true);
    expect(endsWithSuffix(sent[0]!.data, suffix)).toBe(false);
  });
  it("a deposit approves the stock, supplies it, and turns collateral on when it is off; every write ends with the suffix", async () => {
    const { wallet, sent } = fakeWallet({ usingAsCollateral: false });
    await sendDeposit(wallet, nvdac, 3_00000011n, 0n);
    expect(sent).toHaveLength(3);
    expect(sent[0]!.to.toLowerCase()).toBe(nvdac.underlying.toLowerCase());
    const supply = decodeFunctionData({ abi: writeAbi, data: sent[1]!.data });
    expect(supply.functionName).toBe("supply");
    expect(supply.args).toEqual([5n, 3_00000011n, account]);
    const flag = decodeFunctionData({ abi: writeAbi, data: sent[2]!.data });
    expect(flag.functionName).toBe("setUsingAsCollateral");
    expect(flag.args).toEqual([5n, true, account]);
    for (const tx of sent) expect(endsWithSuffix(tx.data, suffix)).toBe(true);
  });
  it("a deposit does not send the collateral switch when it is already on", async () => {
    const { wallet, sent } = fakeWallet({ usingAsCollateral: true });
    await sendDeposit(wallet, nvdac, 1n, 0n);
    expect(sent).toHaveLength(2);
  });
  it("a retry after the supply went through and the collateral switch was refused sends only the switch", async () => {
    const { wallet, sent, live } = fakeWallet({ usingAsCollateral: false, usdcAllowance: 10n ** 12n });
    const before = live.supplied;
    live.rejectSwitch = true;
    await expect(sendDeposit(wallet, nvdac, 3_00000011n, before)).rejects.toThrow();
    expect(sent).toHaveLength(1); // the supply only
    expect(decodeFunctionData({ abi: writeAbi, data: sent[0]!.data }).functionName).toBe("supply");
    await sendDeposit(wallet, nvdac, 3_00000011n, before);
    expect(sent).toHaveLength(2);
    expect(decodeFunctionData({ abi: writeAbi, data: sent[1]!.data }).functionName).toBe("setUsingAsCollateral");
    expect(live.supplied).toBe(3_00000011n); // supplied once
  });
  it("a retry sends nothing for a deposit that is whole: supplied and switched on already", async () => {
    const { wallet, sent } = fakeWallet({ usingAsCollateral: true, supplied: 7n, usdcAllowance: 10n ** 12n });
    await sendDeposit(wallet, nvdac, 5n, 2n); // 2 before the flow, 5 deposited: 7 supplied now
    expect(sent).toHaveLength(0);
  });
  it("a deposit still short of the flow's amount sends the supply again", async () => {
    const { wallet, sent } = fakeWallet({ usingAsCollateral: true, supplied: 4n, usdcAllowance: 10n ** 12n });
    await sendDeposit(wallet, nvdac, 5n, 2n);
    expect(sent).toHaveLength(1);
  });
  it("a borrow is refused on another network, and nothing is sent", async () => {
    const { wallet, sent, live } = fakeWallet();
    live.chain = "0x1";
    await expect(sendBorrow(wallet, 1n)).rejects.toThrow("Switch your wallet to Base. Nothing was sent.");
    expect(sent).toHaveLength(0);
  });
  it("the deposit stops before the collateral switch when the network changes after the supply", async () => {
    const { wallet, sent, live } = fakeWallet({ usingAsCollateral: false, usdcAllowance: 0n });
    let n = 0;
    live.afterSend = () => {
      n += 1;
      if (n === 2) live.chain = "0x1";
    };
    await expect(sendDeposit(wallet, nvdac, 1n, 0n)).rejects.toThrow("Switch your wallet to Base. Nothing was sent.");
    expect(sent).toHaveLength(2);
  });
  it("reads the wallet's balance of a token", async () => {
    const { wallet } = fakeWallet();
    expect(await tokenBalance(wallet, nvdac.underlying)).toBe(5n * 10n ** 9n);
  });
});

describe("wallet check (story 49)", () => {
  it("passes a plain wallet", async () => {
    expect(await checkWallet(fakeWallet().wallet)).toEqual({ ok: true, kind: "plain" });
  });
  it("passes a smart wallet that answers EIP-1271", async () => {
    expect(await checkWallet(fakeWallet({ code: "0x6001" }).wallet)).toEqual({ ok: true, kind: "smart" });
  });
  it("fails a smart wallet that does not answer, with the reason", async () => {
    const r = await checkWallet(fakeWallet({ code: "0x6001", callError: true }).wallet);
    expect(r).toMatchObject({ ok: false });
    if (!r.ok) expect(r.reason).toBe("This smart wallet doesn't support the signatures Aave needs.");
  });
});

describe("errors", () => {
  it("tells a rejection in the wallet from a failure", async () => {
    const rejection = Object.assign(new Error("User rejected the request."), { code: 4001 });
    const { wallet } = fakeWallet({ signError: rejection });
    await expect(signManagers(wallet)).rejects.toSatisfy(isRejection);
    expect(isRejection(new Error("execution reverted"))).toBe(false);
    expect(reasonOf(new Error("boom\nstack"))).toBe("boom");
    expect(describeFailure(rejection)).toEqual({ kind: "rejected", text: "You rejected the request in your wallet. Nothing changed." });
    expect(describeFailure(new Error("reverted\nat x"))).toEqual({ kind: "failed", text: "The transaction failed: reverted." });
    // A wallet that does not know the request (EIP-1193 4200, JSON-RPC -32601 or -32004), even inside a wrapper: plain words. Any other error keeps its own reason.
    const plain = { kind: "failed", text: "The transaction failed. Your wallet does not support this action." };
    for (const code of [4200, -32601, -32004]) {
      expect(describeFailure(Object.assign(new Error("The Provider does not support the requested method."), { code }))).toEqual(plain);
      expect(describeFailure(Object.assign(new Error("Request failed"), { cause: Object.assign(new Error("x"), { code }) }))).toEqual(plain);
    }
    expect(describeFailure(Object.assign(new Error("Internal error"), { code: -32603 }))).toEqual({ kind: "failed", text: "The transaction failed: Internal error." });
  });
});

describe("a write goes out only on the expected chain and for the owner, checked at that moment", () => {
  const REFUSAL = "Switch your wallet to Base. Nothing was sent.";

  it("refuses to send after the wallet switched network following the signature (turn off: sign, then send)", async () => {
    const { wallet, sent, live } = fakeWallet();
    const permit = await signPermit(wallet, 5, 0n);
    live.chain = "0x1";
    await expect(sendRevoke(wallet, permit)).rejects.toThrow(REFUSAL);
    expect(sent).toHaveLength(0);
  });

  it("refuses to sign on the wrong network", async () => {
    const { wallet, signed, live } = fakeWallet();
    live.chain = "0x1";
    await expect(signManagers(wallet)).rejects.toThrow(REFUSAL);
    await expect(signPermit(wallet, 5, 1n)).rejects.toThrow(REFUSAL);
    expect(signed).toHaveLength(0);
  });

  it("refuses the repay itself when the network changes between the approval and the repay", async () => {
    const { wallet, sent, live } = fakeWallet({ usdcAllowance: 0n });
    live.afterSend = () => {
      live.chain = "0x1";
    };
    await expect(sendRepay(wallet, 100_000_000n)).rejects.toThrow(REFUSAL);
    expect(sent).toHaveLength(1); // the approval only
    expect(sent[0]!.to.toLowerCase()).toBe(view.usdcToken.toLowerCase());
  });

  it("refuses a withdraw when the wallet's account is no longer the loan's owner", async () => {
    const { wallet, sent, live } = fakeWallet();
    live.account = "0x70997970C51812dc3A010C7d01b50e0d17dc79C8";
    await expect(sendWithdraw(wallet, 5, 1n)).rejects.toThrow("Switch your wallet to the account that owns this loan. Nothing was sent.");
    expect(sent).toHaveLength(0);
  });

  it("the page text for these refusals is the plain line, never a stack", () => {
    expect(describeFailure(new NotReadyError(REFUSAL))).toEqual({ kind: "failed", text: REFUSAL });
    const mismatch = new ChainMismatchError({ chain: { id: 8453, name: "Base" } as never, currentChainId: 1 });
    expect(describeFailure(mismatch)).toEqual({ kind: "failed", text: REFUSAL });
  });
});

describe("receipt polling follows the chain's block time (Base makes a block every 0.2 s)", () => {
  it("finds the receipt within about a second after it appears, not after viem's 4 s default", async () => {
    const { wallet } = fakeWallet({ missingReceipts: 2 });
    const started = Date.now();
    await sendWithdraw(wallet, 5, 1n);
    expect(Date.now() - started).toBeLessThan(2500);
  });
});

describe("a transaction that was sent but whose result is not known", () => {
  afterEach(() => void vi.useRealTimers());
  /** Runs the send with no receipt until the page gives up the wait, and gives what it throws. */
  async function unknown(wallet: Wallet, send: () => Promise<unknown>) {
    vi.useFakeTimers();
    const failed = send().then(
      () => Promise.reject(new Error("the send ended well")),
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(40_000);
    const f = describeFailure(await failed);
    if (f.kind !== "unknown") throw new Error(`kind ${f.kind}: ${f.text}`);
    return f;
  }
  it("is not a failure: it keeps the transaction and never says failed or nothing changed", async () => {
    const { wallet, sent, live } = fakeWallet();
    live.receiptError = true;
    const f = await unknown(wallet, () => sendWithdraw(wallet, 5, 1n));
    expect(sent).toHaveLength(1);
    expect(f.sent).toEqual({ hash: toHex(1n, { size: 32 }), step: "main" });
    expect(f.text).not.toMatch(/fail|nothing/i);
  });
  it("an approval with no known result stops there, and says that it was the approval", async () => {
    const { wallet, sent, live } = fakeWallet({ usdcAllowance: 0n });
    live.receiptError = true;
    const f = await unknown(wallet, () => sendRepay(wallet, 100n));
    expect(sent).toHaveLength(1);
    expect(f.sent.step).toBe("approval");
  });
  it("is looked up later: success, failed, or still unknown", async () => {
    const { wallet, live } = fakeWallet();
    const tx = { hash: toHex(1n, { size: 32 }), step: "main" as const };
    live.receiptError = true;
    expect(await receiptResult(wallet.provider, tx, 8453)).toBe("unknown");
    live.receiptError = false;
    expect(await receiptResult(wallet.provider, tx, 8453)).toBe("success");
    live.status = "0x0";
    expect(await receiptResult(wallet.provider, tx, 8453)).toBe("failed");
    expect(await receiptResult(null, tx, 8453)).toBe("unknown");
    expect(await receiptResult(wallet.provider, { hash: null, reason: "x", step: "main" }, 8453)).toBe("unknown");
  });
  it("not found is only what a working node of the right chain says: not an error, a pending transaction or another chain", async () => {
    const { wallet, live } = fakeWallet({ missingReceipts: 100 });
    const tx = { hash: toHex(1n, { size: 32 }), step: "main" as const };
    expect(await receiptResult(wallet.provider, tx, 8453)).toBe("unknown"); // the node still knows it as pending
    const lost: Eip1193 = { request: (a) => (a.method === "eth_getTransactionByHash" ? Promise.resolve(null) : wallet.provider.request(a)) };
    expect(await receiptResult(lost, tx, 8453)).toBe("notFound");
    const broken: Eip1193 = { request: (a) => (a.method === "eth_getTransactionByHash" ? Promise.reject(Object.assign(new Error("down"), { code: 4200 })) : wallet.provider.request(a)) };
    expect(await receiptResult(broken, tx, 8453)).toBe("unknown");
    live.chain = "0x1";
    expect(await receiptResult(lost, tx, 8453)).toBe("unknown");
  });
  it("a node that never answers is not waited for", async () => {
    vi.useFakeTimers();
    const got = receiptResult({ request: () => new Promise(() => {}) }, { hash: toHex(1n, { size: 32 }), step: "main" }, 8453);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await got).toBe("unknown");
  });
  it.each(["User canceled", "Transaction was cancelled by user", "Ledger device: Condition of use not satisfied (denied by the user?) (0x6985)"])("a rejection in other words: %s", (text) => {
    expect(isRejection(new Error(text))).toBe(true);
  });
  it.each([
    ["a node error", -32000, "The wallet could not send the transaction."],
    ["an internal error", -32603, "Internal JSON-RPC error."],
    ["a lost connection", 4900, "The provider is disconnected."],
    ["an error with no code", undefined, "timeout"],
    ["a used nonce", -32000, "nonce too low"],
  ])("a wallet that answers the send with %s may have sent it: not known, never failed", async (_, code, message) => {
    const { wallet, live } = fakeWallet();
    live.sendError = Object.assign(new Error(message), { code });
    const asked: string[] = [];
    const provider: Eip1193 = { request: (a) => (asked.push(a.method), wallet.provider.request(a)) };
    const f = describeFailure(await sendWithdraw({ ...wallet, provider }, 5, 1n).catch((e: unknown) => e));
    // A second request could send it twice, so it is asked once.
    expect(asked.filter((m) => m.endsWith("_sendTransaction"))).toEqual(["eth_sendTransaction"]);
    expect(f).toMatchObject({ kind: "unknown", sent: { hash: null, step: "main", reason: expect.any(String) } });
  });
  it.each([
    ["a missing permission", 4100, "The requested account has not been authorized."],
    ["a check that says it would revert", 3, "execution reverted"],
    ["too little ETH for gas", -32000, "insufficient funds for gas * price + value"],
  ])("a wallet that refuses before it sends (%s) is a failure", async (_, code, message) => {
    const { wallet, live } = fakeWallet();
    live.sendError = Object.assign(new Error(message), { code });
    expect(describeFailure(await sendWithdraw(wallet, 5, 1n).catch((e: unknown) => e)).kind).toBe("failed");
  });
  it("a rejection of the send in the wallet changed nothing", async () => {
    const { wallet, live } = fakeWallet();
    live.sendError = Object.assign(new Error("no"), { code: 4001 });
    expect(describeFailure(await sendWithdraw(wallet, 5, 1n).catch((e: unknown) => e)).kind).toBe("rejected");
  });
  it("says each transaction when it is sent, and when its result is known, so that the page can keep it", async () => {
    const { wallet, live } = fakeWallet({ usdcAllowance: 0n });
    const heard: unknown[] = [];
    const listening = { ...wallet, onSent: (s: unknown) => heard.push(s) };
    await sendRepay(listening, 100n);
    const hash = (n: bigint) => toHex(n, { size: 32 });
    expect(heard).toEqual([{ hash: hash(1n), step: "approval" }, null, { hash: hash(2n), step: "main" }, null]);
    heard.length = 0;
    live.status = "0x0";
    await sendWithdraw(listening, 5, 1n).catch(() => {});
    expect(heard.at(-1)).toBeNull();
    heard.length = 0;
    live.sendError = new Error("timeout");
    await sendWithdraw(listening, 5, 1n).catch(() => {});
    expect(heard).toEqual([]);
  });
  it("a transaction that the user cancelled in the wallet never counts as done", async () => {
    const { wallet, live } = fakeWallet();
    live.cancelled = true;
    vi.useFakeTimers();
    const err = sendWithdraw(wallet, 5, 1n).then(
      () => "done",
      (e: unknown) => describeFailure(e),
    );
    await vi.advanceTimersByTimeAsync(20_000);
    expect(await err).toEqual({ kind: "failed", text: "The transaction failed: Another transaction from your wallet took its place, so it did not run." });
  });
  it("a transaction that failed on the chain is a failure", async () => {
    const { wallet, live } = fakeWallet();
    live.status = "0x0";
    const err = await sendWithdraw(wallet, 5, 1n).catch((e: unknown) => e);
    expect(describeFailure(err)).toEqual({ kind: "failed", text: "The transaction failed: The transaction failed on Base." });
  });
});

describe("the page hears when the wallet is asked to send", () => {
  it("right before each send, with its step, and before the wallet answers", async () => {
    const { wallet, sent } = fakeWallet();
    const asked: { step: string; sentBefore: number }[] = [];
    await sendWithdraw({ ...wallet, onAsking: (step) => asked.push({ step, sentBefore: sent.length }) }, 5, 400_000n);
    expect(asked).toEqual([{ step: "main", sentBefore: 0 }]);
  });
  it("never when the wallet is on the wrong chain, as nothing is asked", async () => {
    const { wallet, live } = fakeWallet();
    live.chain = "0x1";
    const asked: string[] = [];
    await expect(sendWithdraw({ ...wallet, onAsking: (step) => asked.push(step) }, 5, 1n)).rejects.toThrow();
    expect(asked).toEqual([]);
  });
});
