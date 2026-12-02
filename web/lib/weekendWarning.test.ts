import { describe, expect, it } from "vitest";
import { etText, parseWeekendWarning, raiseTriggerPrefill, warningApplies, warningText } from "./weekendWarning";
import type { RuleBounds } from "./ruleInput";

const bounds: RuleBounds = { minTrigger: 105, maxTrigger: 135, minTargetGap: 5, maxTarget: 160 };

const inWindow = {
  state: "live",
  warningWindow: true,
  hasLoan: true,
  pauseStart: "2026-12-05T01:00:00Z",
  pauseEnd: "2026-12-07T01:00:00Z",
  healthFactorAtEstimate: "1.19",
  stocks: [],
};

describe("parseWeekendWarning", () => {
  it("reads the window, the pause times and the health factor at the estimate", () => {
    expect(parseWeekendWarning(inWindow)).toEqual({
      paused: false,
      pauseStart: "2026-12-05T01:00:00Z",
      pauseEnd: "2026-12-07T01:00:00Z",
      healthFactorAtEstimate: "1.19",
    });
  });
  it("gives nothing outside the window, with no loan, or with no estimate", () => {
    expect(parseWeekendWarning({ ...inWindow, warningWindow: false, pauseStart: null, pauseEnd: null })).toBeNull();
    expect(parseWeekendWarning({ ...inWindow, hasLoan: false })).toBeNull();
    expect(parseWeekendWarning({ ...inWindow, healthFactorAtEstimate: null })).toBeNull();
    expect(parseWeekendWarning({ ...inWindow, state: "no-calendar", warningWindow: false })).toBeNull();
  });
  it("works in the paused state too", () => {
    const w = parseWeekendWarning({ ...inWindow, state: "paused" });
    expect(w?.healthFactorAtEstimate).toBe("1.19");
    expect(w?.paused).toBe(true);
  });
  it("refuses an answer of the wrong shape", () => {
    expect(() => parseWeekendWarning(null)).toThrow();
    expect(() => parseWeekendWarning({ ...inWindow, pauseStart: null })).toThrow();
    expect(() => parseWeekendWarning({ ...inWindow, warningWindow: "yes" })).toThrow();
  });
});

describe("warningApplies", () => {
  it("is true when the health factor at the estimate is under the trigger plus 0.05", () => {
    expect(warningApplies("1.19", "1.15")).toBe(true);
    expect(warningApplies("1.10", "1.15")).toBe(true);
  });
  it("is false at or above the trigger plus 0.05", () => {
    expect(warningApplies("1.20", "1.15")).toBe(false);
    expect(warningApplies("1.80", "1.15")).toBe(false);
  });
  it("is false for text that is not a health factor", () => {
    expect(warningApplies("n/a", "1.15")).toBe(false);
  });
});

describe("raiseTriggerPrefill", () => {
  it("sets the trigger to the estimate plus 0.05 and keeps a target that still fits", () => {
    expect(raiseTriggerPrefill("1.19", { trigger: "1.15", target: "1.30" }, bounds)).toEqual({ kind: "raise", trigger: 124, target: 130 });
  });
  it("lifts the target to the trigger plus the least gap when the old target no longer fits", () => {
    expect(raiseTriggerPrefill("1.19", { trigger: "1.15", target: "1.20" }, bounds)).toEqual({ kind: "raise", trigger: 124, target: 129 });
  });
  it("caps the trigger at the contract's largest trigger", () => {
    expect(raiseTriggerPrefill("1.40", { trigger: "1.20", target: "1.30" }, bounds)).toEqual({ kind: "raise", trigger: 135, target: 140 });
  });
  it("keeps the target at or under the largest target", () => {
    const tight: RuleBounds = { ...bounds, maxTarget: 138 };
    expect(raiseTriggerPrefill("1.40", { trigger: "1.20", target: "1.30" }, tight)).toEqual({ kind: "none" });
  });
  it("offers nothing when the new trigger would not be above the current one", () => {
    expect(raiseTriggerPrefill("1.05", { trigger: "1.15", target: "1.30" }, bounds)).toEqual({ kind: "none" });
    expect(raiseTriggerPrefill("1.10", { trigger: "1.15", target: "1.30" }, bounds)).toEqual({ kind: "none" });
    expect(raiseTriggerPrefill("1.50", { trigger: "1.35", target: "1.45" }, bounds)).toEqual({ kind: "none" });
  });
  it("offers nothing for text that is not a health factor", () => {
    expect(raiseTriggerPrefill("n/a", { trigger: "1.15", target: "1.30" }, bounds)).toEqual({ kind: "none" });
  });
});

describe("warning words", () => {
  const w = { paused: false, pauseStart: "2026-12-05T01:00:00Z", pauseEnd: "2026-12-07T01:00:00Z", healthFactorAtEstimate: "1.19" };
  it("writes pause times in New York time, winter and summer", () => {
    expect(etText("2026-12-05T01:00:00Z")).toBe("Friday 20:00 ET");
    expect(etText("2026-07-11T00:00:00Z")).toBe("Friday 20:00 ET");
  });
  it("states the estimate and the trigger as numbers and says the guard cannot act at the reopen jump", () => {
    const t = warningText(w, "1.15");
    expect(t).toContain("pause on Friday 20:00 ET and resume on Sunday 20:00 ET");
    expect(t).toContain("health factor is 1.19");
    expect(t).toContain("trigger is 1.15");
    expect(t).toContain("The guard cannot act inside the price jump when the market reopens.");
  });
  it("says the prices are paused while they are", () => {
    expect(warningText({ ...w, paused: true }, "1.15")).toContain("paused until Sunday 20:00 ET");
  });
  it("never uses the banned words", () => {
    for (const t of [warningText(w, "1.15"), warningText({ ...w, paused: true }, "1.15")]) expect(t).not.toMatch(/safe|guarantee|insur/i);
  });
});
