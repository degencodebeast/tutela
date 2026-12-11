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
    expect(plainRefusal("RuleOff()")).toBe("The guard is off.");
    expect(plainRefusal("RuleOn()")).toBe("The guard is already on.");
    for (const unknown of ["Something(x=1)", "reverted without a reason", "unknown reason", "execution reverted: nope", ""]) {
      expect(plainRefusal(unknown)).toBe("The guard can't step in right now.");
    }
  });
  it("a wallet or node message that carries a guard error name says the plain words instead", () => {
    const viem = `The contract function "protect" reverted with the following reason: custom error 'RuleOff()'`;
    const out = plainInside(viem);
    expect(out).toBe("The guard is off.");
    expect(plainInside("User rejected the request.")).toBe("User rejected the request.");
    expect(plainInside("custom error 'Foo()'")).toBe("custom error 'Foo()'");
  });
  it("says what the contract does for the two checks that run inside the call", () => {
    expect(plainRefusal("Oversell(stockIn=2, maxStockIn=1)")).toBe("The sale price is too low.");
    expect(plainRefusal("SaleShort(got=1, need=2)")).toBe("The sale wouldn't raise enough USDC.");
  });
  it("says each guard refusal in plain words", () => {
    const words: Record<string, string> = {
      InCooldown: "The guard waits 15 minutes after a rescue reaches its target.",
      WindowBudgetUsed: "The guard has repaid as much as it can for now. It can try again within about 2 minutes.",
      StockOff: "Tutela's owner has turned off this stock.",
      RepayBelowMinimum: "The amount to repay is too small.",
      HealthNotRaised: "Selling stock now wouldn't help this loan.",
      ReservePaused: "Aave has paused this stock.",
      FeedTooOld: "The stock price is too old, so the guard is waiting for a new one.",
      UnknownReserve: "The guard doesn't support this stock.",
      NotAStock: "The guard doesn't support this stock.",
      FeeAtCeiling: "The trading fee for this stock is too high right now.",
      WrongPool: "This stock's trading pool isn't the one the guard uses.",
      NotYourSignature: "A different wallet signed this. Sign again with the wallet that owns the loan.",
      SignatureUsed: "That signature was already used. Start again.",
      WrongPermit: "The guard limit you signed isn't valid. Start again.",
      WrongPositionManagers: "The permission you signed isn't valid. Start again.",
    };
    for (const [name, text] of Object.entries(words)) expect(plainRefusal(`${name}()`), name).toBe(text);
  });
  it("HealthStaysUnderOne names the limit that set the repay (the contract's RepayLimit order), and says the check is right after the withdraw", () => {
    const base = "The guard can't repay enough to bring this loan back above 1.00.";
    expect(plainRefusal("HealthStaysUnderOne(limit=0, healthFactor=0.99)")).toBe(base);
    expect(plainRefusal("HealthStaysUnderOne(limit=1, healthFactor=0.98)")).toBe(base);
    expect(plainRefusal("HealthStaysUnderOne(limit=2, healthFactor=0.97)")).toBe(base);
    expect(plainRefusal("HealthStaysUnderOne(limit=3, healthFactor=0.96)")).toBe(`${base} Raise the guard limit.`);
    expect(plainRefusal("HealthStaysUnderOne(limit=4, healthFactor=0.95)")).toBe(`${base} Deposit more stock.`);
    for (const other of ["HealthStaysUnderOne(limit=9, healthFactor=0.97)", "HealthStaysUnderOne()", "HealthStaysUnderOne(healthFactor=0.9)"]) {
      expect(plainRefusal(other), other).toBe(base);
    }
    // A wallet message carries no readable limit: the words name none.
    expect(plainInside("execution reverted: custom error 'HealthStaysUnderOne(uint8,uint256)'")).toBe(base);
  });
  it("an error of setup, a rule change or a top-up says its own sentence, never that protect cannot run", () => {
    const setupErrors = ["NotYourSignature", "WrongPositionManagers", "WrongPermit", "SignatureUsed", "BadTrigger", "BadTarget"];
    const said = setupErrors.map((n) => plainInside(`execution reverted: ${n}()`));
    for (const [i, text] of said.entries()) {
      expect(text, setupErrors[i]).not.toMatch(/protect|step in/i);
      expect(text, setupErrors[i]).toMatch(/nothing changed|Start again|Sign again/);
    }
    expect(new Set(said).size).toBe(setupErrors.length);
    expect(plainRefusal("BadTrigger(trigger=1)")).toBe("The trigger is outside the range the guard accepts, so nothing changed.");
    expect(plainRefusal("BadTarget(trigger=1, target=2)")).toBe("The target is too close to the trigger or above the highest target the guard accepts, so nothing changed.");
  });
  it("an error only the owner's calls or the sale's callback can give never says that protect cannot run", () => {
    for (const n of ["FeeNotLowered", "MinTipOutOfBounds", "NoFeeRecipient", "NotMorpho", "NotThePool", "OwnableInvalidOwner", "OwnableUnauthorizedAccount", "ReentrancyGuardReentrantCall", "SafeERC20FailedOperation", "SliceCapNotLowered"]) {
      expect(plainInside(`execution reverted: ${n}()`), n).toBe("The guard refused this, so nothing changed.");
    }
  });
  it("a refusal that contradicts the rule shown is spotted", () => {
    expect(contradictsRule("RuleOff()", true)).toBe(true);
    expect(contradictsRule("RuleOff()", false)).toBe(false);
    expect(contradictsRule("RuleOn()", false)).toBe(true);
    expect(contradictsRule("StockOff(reserveId=5)", true)).toBe(false);
  });
});
