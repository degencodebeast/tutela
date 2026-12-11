import { describe, expect, it } from "vitest";
import { BaseError, ChainMismatchError, toHex, type Hex } from "viem";
import { builderCodeSuffix } from "./builderCode";
import { describeFailure, sendWithdraw, type Eip1193, type Wallet } from "./flows";
import { parseGuardView } from "./guardView";

const account = "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC" as const;
const view = parseGuardView({
  block: 100,
  address: account, mode: "fork", label: "Replay on a copy of Base", hasLoan: true, healthFactor: "1.20", chainId: 8453,
  guard: "0x7679D40aA37eB000AAbAED470DB7ba59334Fd594", spoke: "0x17905Db0e4A3514467539956c084180616AE7B8D",
  giver: "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08", taker: "0x8481204E528735aF2F3391AD98f36E757A56D695",
  usdcToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  rule: { active: false, trigger: "0.00", target: "0.00", stockReserveId: 0, stockSymbol: "AAPLc" },
  approvals: { giver: false, taker: false }, allowanceLeft: "0", supplied: "0", minSlice: "0", debtUnits: "1000000000", holdings: [],
  status: { kind: "off" },
  limits: { minTriggerWad: "1130000000000000000", maxTriggerWad: "1360000000000000000", minTargetGapWad: "60000000000000000", maxTargetWad: "1610000000000000000" },
});

describe("a wallet that switches between assertReady and viem's own chain read", () => {
  it("shows the plain refusal", async () => {
    let chainReads = 0;
    const sent: unknown[] = [];
    const provider: Eip1193 = {
      async request({ method, params }) {
        if (method === "eth_chainId") return ++chainReads === 1 ? "0x2105" : "0x1";
        if (method === "eth_accounts") return [account];
        if (method === "eth_sendTransaction") { sent.push(params); return toHex(1n, { size: 32 }); }
        throw new Error(`unexpected ${method}`);
      },
    };
    const w: Wallet = { provider, account, view, suffix: builderCodeSuffix("bc_tutela_test") as Hex };
    let err: unknown;
    try { await sendWithdraw(w, 5, 1n); } catch (e) { err = e; }
    
    expect(sent).toHaveLength(0);
    expect(describeFailure(err).text).toBe("Switch your wallet to Base and try again. Nothing was sent.");
  });
});

describe("failure lines never end in two periods", () => {
  it("a reason that already ends with a period gets no second one", () => {
    expect(describeFailure(new BaseError("The request failed.")).text).toBe("The transaction failed. The request failed.");
    expect(describeFailure(new Error("boom.\nstack")).text).toBe("The transaction failed. Boom.");
    expect(describeFailure(new Error("boom")).text).toBe("The transaction failed. Boom.");
  });
});

describe("describeFailure finds a viem ChainMismatchError inside its wrapping errors", () => {
  it("reads it from a real viem error chain", () => {
    const inner = new ChainMismatchError({ chain: { id: 8453, name: "Base" } as never, currentChainId: 1 });
    const wrapped = new BaseError("The transaction failed.", { cause: new BaseError("outer", { cause: inner }) });
    expect(describeFailure(wrapped).text).toBe("Switch your wallet to Base and try again. Nothing was sent.");
  });
});
