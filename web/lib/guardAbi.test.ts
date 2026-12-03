import { describe, expect, it } from "vitest";
import { toEventSelector, toFunctionSelector, type AbiFunction } from "viem";
import committed from "../../config/abi/TutelaGuard.json";
import { guardAbi } from "./flows";

// The page writes to the guard with four functions. Their ABI is the committed one that the deploy writes from the
// Foundry build, not a copy typed in the page.
const PAGE_CALLS = ["setup", "setRule", "topUp", "revoke"] as const;

describe("the page's guard ABI", () => {
  it("holds exactly the functions the page calls, as the committed TutelaGuard ABI has them", () => {
    const fromFile = (committed as unknown as AbiFunction[]).filter((i) => i.type === "function" && (PAGE_CALLS as readonly string[]).includes(i.name));
    expect(fromFile.map((f) => f.name).sort()).toEqual([...PAGE_CALLS].sort());
    expect(guardAbi).toEqual(fromFile);
  });

  it("has each call's selector as the Solidity signature gives it", () => {
    const sig: Record<(typeof PAGE_CALLS)[number], string> = {
      setup: "setup((address,(address,bool)[],uint256,uint256),bytes,(address,uint256,address,address,uint256,uint256,uint256),bytes,uint256,uint256)",
      setRule: "setRule(uint256,uint256)",
      topUp: "topUp((address,uint256,address,address,uint256,uint256,uint256),bytes)",
      revoke: "revoke((address,uint256,address,address,uint256,uint256,uint256),bytes)",
    };
    for (const name of PAGE_CALLS) {
      const item = guardAbi.find((i) => i.type === "function" && i.name === name) as AbiFunction;
      expect(toFunctionSelector(item), name).toBe(toFunctionSelector(sig[name]));
    }
  });

  it("has no protect call: the keeper sends it, never the page", () => {
    expect(guardAbi.some((i) => i.type === "function" && i.name === "protect")).toBe(false);
  });

  it("has the Receipt event with the topic that the server reads", () => {
    const event = (committed as unknown as { type: string; name?: string }[]).find((i) => i.type === "event" && i.name === "Receipt");
    expect(event).toBeDefined();
    const sig =
      "Receipt(address,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,uint256,address)";
    expect(toEventSelector(event as never)).toBe(toEventSelector(sig));
  });
});
