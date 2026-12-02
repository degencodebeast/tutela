import { describe, expect, it } from "vitest";
import { checkRule, defaultAllowance, parseAllowance, parseHundredths, triggerAboveHealth, toWad } from "./ruleInput";

describe("parseHundredths: a health factor input has at most two decimals", () => {
  it("reads 1.15 as 115", () => {
    expect(parseHundredths("1.15")).toBe(115);
    expect(parseHundredths("1.2")).toBe(120);
    expect(parseHundredths("2")).toBe(200);
  });
  it("refuses a third decimal, text, a sign or nothing", () => {
    for (const bad of ["1.155", "", "abc", "-1.2", "1,2", "1.", ".5", " 1.2"]) expect(parseHundredths(bad)).toBeNull();
  });
});

describe("checkRule: bounds from the contract (trigger 1.12 to 1.35, target at least 0.05 above, at most 1.6)", () => {
  it("accepts the defaults 1.15 and 1.25", () => {
    expect(checkRule(115, 125)).toEqual({ ok: true });
  });
  it("accepts both ends of the trigger range and the largest target", () => {
    expect(checkRule(112, 160)).toEqual({ ok: true });
    expect(checkRule(135, 160)).toEqual({ ok: true });
  });
  it("refuses a trigger under 1.12 or over 1.35", () => {
    expect(checkRule(111, 125)).toMatchObject({ ok: false, field: "trigger" });
    expect(checkRule(136, 160)).toMatchObject({ ok: false, field: "trigger" });
  });
  it("refuses a target under trigger + 0.05 or over 1.6", () => {
    expect(checkRule(115, 119)).toMatchObject({ ok: false, field: "target" });
    expect(checkRule(115, 120)).toEqual({ ok: true });
    expect(checkRule(115, 161)).toMatchObject({ ok: false, field: "target" });
  });
});

describe("toWad", () => {
  it("turns hundredths into an 18 decimal integer", () => {
    expect(toWad(115)).toBe(1_150_000_000_000_000_000n);
  });
});

describe("triggerAboveHealth (R53)", () => {
  it("warns when the trigger is above the health factor shown", () => {
    expect(triggerAboveHealth(122, "1.20")).toBe(true);
    expect(triggerAboveHealth(121, "1.20")).toBe(true);
  });
  it("does not warn at or under it", () => {
    expect(triggerAboveHealth(120, "1.20")).toBe(false);
    expect(triggerAboveHealth(115, "1.20")).toBe(false);
  });
  it("does not warn when the loan has no health factor", () => {
    expect(triggerAboveHealth(135, null)).toBe(false);
  });
});

describe("allowance", () => {
  it("defaults to all the guarded stock supplied, with every decimal", () => {
    expect(defaultAllowance(1_000_000_000n, 8)).toBe("10");
    expect(defaultAllowance(261_068_190n, 8)).toBe("2.6106819");
    expect(defaultAllowance(0n, 8)).toBe("0");
  });
  it("parses a decimal amount into units", () => {
    expect(parseAllowance("2.5", 8)).toBe(250_000_000n);
    expect(parseAllowance("10", 8)).toBe(1_000_000_000n);
  });
  it("refuses zero, a negative, text and too many decimals", () => {
    for (const bad of ["0", "0.0", "-1", "abc", "", "1.123456789", "1e3"]) expect(parseAllowance(bad, 8)).toBeNull();
  });
});
