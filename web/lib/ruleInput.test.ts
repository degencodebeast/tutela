import { describe, expect, it } from "vitest";
import { boundsFromWad, checkRule, type RuleBounds, defaultAllowance, parseAllowance, parseHundredths, triggerAboveHealth, toWad } from "./ruleInput";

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

// Distinct bounds, so a swap between any two fails: trigger 1.13 to 1.36, gap 0.06, largest target 1.61.
const bounds: RuleBounds = { minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161 };

describe("checkRule follows the bounds it is given", () => {
  it("accepts a rule inside them", () => {
    expect(checkRule(115, 125, bounds)).toEqual({ ok: true });
    expect(checkRule(113, 161, bounds)).toEqual({ ok: true });
    expect(checkRule(136, 161, bounds)).toEqual({ ok: true });
  });
  it("refuses a trigger outside the trigger range", () => {
    expect(checkRule(112, 125, bounds)).toMatchObject({ ok: false, field: "trigger" });
    expect(checkRule(137, 161, bounds)).toMatchObject({ ok: false, field: "trigger" });
  });
  it("refuses a target under trigger plus the gap, or over the largest target", () => {
    expect(checkRule(115, 120, bounds)).toMatchObject({ ok: false, field: "target" });
    expect(checkRule(115, 121, bounds)).toEqual({ ok: true });
    expect(checkRule(115, 162, bounds)).toMatchObject({ ok: false, field: "target" });
  });
});

describe("boundsFromWad", () => {
  it("turns the contract's 18 decimal values into hundredths", () => {
    expect(boundsFromWad({ minTriggerWad: 1_130_000_000_000_000_000n, maxTriggerWad: 1_360_000_000_000_000_000n, minTargetGapWad: 60_000_000_000_000_000n, maxTargetWad: 1_610_000_000_000_000_000n })).toEqual(bounds);
  });
  it("rounds a minimum up and a maximum down when a bound is off the 0.01 grid", () => {
    expect(boundsFromWad({ minTriggerWad: 1_125_000_000_000_000_000n, maxTriggerWad: 1_365_000_000_000_000_000n, minTargetGapWad: 55_000_000_000_000_000n, maxTargetWad: 1_615_000_000_000_000_000n })).toEqual({
      minTrigger: 113, maxTrigger: 136, minTargetGap: 6, maxTarget: 161,
    });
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
