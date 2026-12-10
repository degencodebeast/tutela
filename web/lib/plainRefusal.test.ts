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
  });
  it("HealthStaysUnderOne names the limit that set the repay (the contract's RepayLimit order), and says the check is right after the withdraw", () => {
    const tail = "is too small: right after the stock is withdrawn your loan would be under 1.00, so Aave would refuse and protect cannot run.";
    expect(plainRefusal("HealthStaysUnderOne(limit=0, healthFactor=0.99)")).toBe(`The repay that the caller asked for ${tail}`);
    expect(plainRefusal("HealthStaysUnderOne(limit=1, healthFactor=0.98)")).toBe(`The repay that the volume budget left in this window allows ${tail}`);
    expect(plainRefusal("HealthStaysUnderOne(limit=2, healthFactor=0.97)")).toBe(`The repay that the slice cap allows ${tail}`);
    expect(plainRefusal("HealthStaysUnderOne(limit=3, healthFactor=0.96)")).toBe(`The repay that the guard's allowance allows ${tail}`);
    expect(plainRefusal("HealthStaysUnderOne(limit=4, healthFactor=0.95)")).toBe(`The repay that your supplied stock allows ${tail}`);
    for (const other of ["HealthStaysUnderOne(limit=9, healthFactor=0.97)", "HealthStaysUnderOne()", "HealthStaysUnderOne(healthFactor=0.9)"]) {
      expect(plainRefusal(other), other).toBe(`The repay ${tail}`);
    }
    // A wallet message carries no readable limit: the words name none.
    expect(plainInside("execution reverted: custom error 'HealthStaysUnderOne(uint8,uint256)'")).toBe(`The repay ${tail}`);
  });
  it("an error of setup, a rule change or a top-up says its own sentence, never that protect cannot run", () => {
    const setupErrors = ["NotYourSignature", "WrongPositionManagers", "WrongPermit", "SignatureUsed", "BadTrigger", "BadTarget"];
    const said = setupErrors.map((n) => plainInside(`execution reverted: ${n}()`));
    for (const [i, text] of said.entries()) {
      expect(text, setupErrors[i]).not.toMatch(/protect/i);
      expect(text, setupErrors[i]).toMatch(/nothing changed/);
    }
    expect(new Set(said).size).toBe(setupErrors.length);
    expect(plainRefusal("BadTrigger(trigger=1)")).toBe("The trigger is outside the range the guard accepts, so nothing changed.");
    expect(plainRefusal("BadTarget(trigger=1, target=2)")).toBe("The target is too close to the trigger or above the highest target the guard accepts, so nothing changed.");
  });
  it("an error only the owner's calls or the sale's callback can give never says that protect cannot run", () => {
    for (const n of ["FeeNotLowered", "MinTipOutOfBounds", "NoFeeRecipient", "NotMorpho", "NotThePool", "OwnableInvalidOwner", "OwnableUnauthorizedAccount", "ReentrancyGuardReentrantCall", "SafeERC20FailedOperation", "SliceCapNotLowered"]) {
      expect(plainInside(`execution reverted: ${n}()`), n).toBe("The guard refused this call, so nothing changed.");
    }
  });
  it("a refusal that contradicts the rule shown is spotted", () => {
    expect(contradictsRule("RuleOff()", true)).toBe(true);
    expect(contradictsRule("RuleOff()", false)).toBe(false);
    expect(contradictsRule("RuleOn()", false)).toBe(true);
    expect(contradictsRule("StockOff(reserveId=5)", true)).toBe(false);
  });
});
