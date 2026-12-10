import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { contradictsRule, plainInside, plainRefusal, REFUSAL_WORDS } from "./plainRefusal";

const abi = JSON.parse(readFileSync(path.resolve(__dirname, "../../config/abi/TutelaGuard.json"), "utf8")) as { abi?: { type: string; name: string }[] } | { type: string; name: string }[];
const names = (Array.isArray(abi) ? abi : (abi.abi ?? [])).filter((x) => x.type === "error").map((x) => x.name);

describe("plain words for a guard refusal", () => {
  it("the contract has errors to cover", () => {
    expect(names.length).toBeGreaterThan(20);
  });
  it("every error of the contract ABI has its own mapping", () => {
    expect(names.filter((n) => !(n in REFUSAL_WORDS))).toEqual([]);
  });
  it("no raw error name, bracket or argument reaches the page", () => {
    for (const n of names) {
      const out = plainRefusal(`${n}(a=1, b=2)`);
      expect(out, n).not.toContain(n);
      expect(out, n).not.toMatch(/[()=]/);
      expect(plainRefusal(`${n}()`), n).toBe(out);
    }
  });
  it("says what the builder asked for the guard being off, and the fallback for anything else", () => {
    expect(plainRefusal("RuleOff()")).toBe("The guard is off for this loan, so protect cannot run.");
    for (const unknown of ["Something(x=1)", "reverted without a reason", "unknown reason", "execution reverted: nope", ""]) {
      expect(plainRefusal(unknown)).toBe("Protect cannot run now.");
    }
  });
  it("a wallet or node message that carries a guard error name says the plain words instead", () => {
    const viem = `The contract function "protect" reverted with the following reason: custom error 'RuleOff()'`;
    const out = plainInside(viem);
    expect(out).toBe("The guard is off for this loan, so protect cannot run.");
    expect(plainInside("User rejected the request.")).toBe("User rejected the request.");
    expect(plainInside("custom error 'Foo()'")).toBe("custom error 'Foo()'");
  });
  it("says what the contract does for the two checks that run inside the call", () => {
    expect(plainRefusal("Oversell(stockIn=2, maxStockIn=1)")).toBe("The sale price would be under the guard's price floor, so protect cannot run now.");
    expect(plainRefusal("HealthStaysUnderOne(limit=1, healthFactor=0.99)")).toBe("A guard limit keeps the repay too small: after the sale your loan would be under 1.00, so Aave would refuse and protect cannot run.");
  });
  it("a refusal that contradicts the rule shown is spotted", () => {
    expect(contradictsRule("RuleOff()", true)).toBe(true);
    expect(contradictsRule("RuleOff()", false)).toBe(false);
    expect(contradictsRule("RuleOn()", false)).toBe(true);
    expect(contradictsRule("StockOff(reserveId=5)", true)).toBe(false);
  });
});
