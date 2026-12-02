import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  etText,
  NO_RAISE_TEXT,
  parseWeekendWarning,
  raiseEffectText,
  raiseTriggerPrefill,
  warningApplies,
  warningText,
  type WeekendWarning,
} from "./weekendWarning";
import type { RuleBounds } from "./ruleInput";

const bounds: RuleBounds = { minTrigger: 105, maxTrigger: 135, minTargetGap: 5, maxTarget: 160 };

const before = {
  state: "live",
  warningWindow: true,
  hasLoan: true,
  asOf: "2026-12-04T20:00:00Z",
  pauseStart: "2026-12-05T01:00:00Z",
  pauseEnd: "2026-12-07T01:00:00Z",
  healthFactor: "1.41",
  healthFactorAtEstimate: null,
  healthFactorStressed: "1.19",
  stressPercent: "12.5",
  stressWindow: "test window",
  stocks: [],
};

const during = { ...before, state: "paused", healthFactorStressed: null, stressPercent: null, stressWindow: null, healthFactorAtEstimate: "1.17" };

function warn(raw: unknown): WeekendWarning {
  const w = parseWeekendWarning(raw);
  if (w === null) throw new Error("no warning");
  return w;
}

describe("parseWeekendWarning", () => {
  it("reads the times, the health factor now and the stress before the pause", () => {
    expect(parseWeekendWarning(before)).toEqual({
      paused: false,
      asOf: "2026-12-04T20:00:00Z",
      pauseStart: "2026-12-05T01:00:00Z",
      pauseEnd: "2026-12-07T01:00:00Z",
      healthFactorNow: "1.41",
      healthFactorAtEstimate: null,
      stress: { percent: "12.5", window: "test window", healthFactorStressed: "1.19" },
    });
  });
  it("reads the perp estimate during the pause", () => {
    const w = warn(during);
    expect(w.paused).toBe(true);
    expect(w.healthFactorAtEstimate).toBe("1.17");
    expect(w.stress).toBeNull();
  });
  it("gives nothing outside the window, with no loan, or with no number to warn about", () => {
    expect(parseWeekendWarning({ ...before, warningWindow: false, pauseStart: null, pauseEnd: null, asOf: null })).toBeNull();
    expect(parseWeekendWarning({ ...before, hasLoan: false })).toBeNull();
    expect(parseWeekendWarning({ ...before, healthFactorStressed: null, stressPercent: null, stressWindow: null })).toBeNull();
    expect(parseWeekendWarning({ ...during, healthFactorAtEstimate: null })).toBeNull();
  });
  it("refuses an answer of the wrong shape", () => {
    expect(() => parseWeekendWarning(null)).toThrow();
    expect(() => parseWeekendWarning({ ...before, pauseStart: null })).toThrow();
    expect(() => parseWeekendWarning({ ...before, warningWindow: "yes" })).toThrow();
    expect(() => parseWeekendWarning({ ...before, healthFactor: null })).toThrow();
  });
});

describe("warningApplies", () => {
  it("warns when the stressed health factor is under the trigger, and not at or above it", () => {
    expect(warningApplies(warn(before), "1.20")).toBe(true);
    expect(warningApplies(warn(before), "1.19")).toBe(false);
    expect(warningApplies(warn(before), "1.10")).toBe(false);
  });
  it("uses the estimate during the pause", () => {
    expect(warningApplies(warn(during), "1.18")).toBe(true);
    expect(warningApplies(warn(during), "1.17")).toBe(false);
  });
});

describe("raiseTriggerPrefill", () => {
  it("sets the trigger to the base plus 0.05 and the target to the trigger plus 0.10", () => {
    expect(raiseTriggerPrefill("1.19", { trigger: "1.20", target: "1.30" }, bounds)).toEqual({ kind: "raise", trigger: 124, target: 134 });
  });
  it("caps the trigger at the contract's largest trigger", () => {
    expect(raiseTriggerPrefill("1.40", { trigger: "1.20", target: "1.30" }, bounds)).toEqual({ kind: "raise", trigger: 135, target: 145 });
  });
  it("caps the target at the largest target", () => {
    expect(raiseTriggerPrefill("1.45", { trigger: "1.20", target: "1.30" }, { ...bounds, maxTrigger: 150 })).toEqual({ kind: "raise", trigger: 150, target: 160 });
  });
  it("offers nothing when the formula gives a trigger at or below the current one", () => {
    expect(raiseTriggerPrefill("1.19", { trigger: "1.24", target: "1.30" }, bounds)).toEqual({ kind: "none" });
    expect(raiseTriggerPrefill("1.10", { trigger: "1.20", target: "1.30" }, bounds)).toEqual({ kind: "none" });
  });
  it("offers nothing when the trigger is already the largest", () => {
    expect(raiseTriggerPrefill("1.50", { trigger: "1.35", target: "1.45" }, bounds)).toEqual({ kind: "none" });
  });
  it("offers nothing when the values fail the contract's bounds", () => {
    expect(raiseTriggerPrefill("1.40", { trigger: "1.20", target: "1.30" }, { ...bounds, maxTarget: 138 })).toEqual({ kind: "none" });
  });
  it("offers nothing for text that is not a health factor", () => {
    expect(raiseTriggerPrefill("n/a", { trigger: "1.15", target: "1.30" }, bounds)).toEqual({ kind: "none" });
  });
});

describe("raiseEffectText", () => {
  it("above the health factor now: sells part of the stock right away, names the fee and the new target, gives no amount", () => {
    const t = raiseEffectText({ stock: "NVDAc", trigger: 124, target: 131, healthFactorNow: "1.10", feePercent: "0.1" });
    expect(t).toBe(
      "This trigger is above your health factor now, so the guard will sell part of your NVDAc right away, for a fee of 0.1% plus the sale price impact. The amount depends on the market at that moment. The sale aims at your new target 1.31.",
    );
  });
  it("at or under the health factor now: acts if the health factor falls below the new trigger", () => {
    expect(raiseEffectText({ stock: "NVDAc", trigger: 124, target: 131, healthFactorNow: "1.41", feePercent: "0.1" })).toBe(
      "The guard will act if your health factor falls below 1.24 while prices are live.",
    );
  });
});

describe("warning words", () => {
  it("writes times in New York time, winter and summer", () => {
    expect(etText("2026-12-05T01:00:00Z")).toBe("Friday 20:00 ET");
    expect(etText("2026-07-11T00:00:00Z")).toBe("Friday 20:00 ET");
  });
  it("is the ticket text before the pause, with every value from the server", () => {
    expect(warningText(warn(before), "1.20")).toBe(
      "Aave's stock prices pause at Friday 20:00 ET and resume at Sunday 20:00 ET. Your health factor at Friday 15:00 ET is 1.41. If your stocks reopened 12.5% lower (the largest reopen move of any of the 8 stocks, test window), it would be 1.19. Your trigger is 1.20. If the reopen price passes your liquidation line in one update, a liquidator can act before the guard. A higher trigger makes the guard act while prices are still live. Past moves do not limit future ones.",
    );
  });
  it("names the pause times the server gives, not a fixed weekend", () => {
    const holiday = warn({ ...before, pauseStart: "2026-12-25T01:00:00Z", pauseEnd: "2026-12-26T01:00:00Z" });
    expect(warningText(holiday, "1.20")).toContain("pause at Thursday 20:00 ET and resume at Friday 20:00 ET");
  });
  it("adds the liquidation line only when the stressed health factor is under 1.0", () => {
    expect(warningText(warn(before), "1.20")).not.toContain("could be liquidated at the reopen");
    const text = warningText(warn({ ...before, healthFactorStressed: "0.97" }), "1.20");
    expect(text.endsWith("After that fall, this loan could be liquidated at the reopen.")).toBe(true);
  });
  it("is the ticket text during the pause, with the perp estimate and no claim that prices are live", () => {
    expect(warningText(warn(during), "1.20")).toBe(
      "Aave's stock prices are paused until Sunday 20:00 ET. On weekend perp prices, your health factor would be about 1.17. This is an estimate, not Aave's number. Your trigger is 1.20. Aave's health factor does not change until the reopen, so the guard waits for it. If the reopen price passes your liquidation line in one update, a liquidator can act before the guard. Past moves do not limit future ones.",
    );
  });
  it("never uses safe, guaranteed, insured or protected, and never says will about the weekend", () => {
    for (const t of [warningText(warn(before), "1.20"), warningText(warn({ ...before, healthFactorStressed: "0.97" }), "1.20"), warningText(warn(during), "1.20"), NO_RAISE_TEXT]) {
      expect(t).not.toMatch(/safe|guarantee|insur|protected|\bwill\b/i);
    }
  });
});

describe("no calendar logic in the page", () => {
  it("the warning files hold no weekday name, weekday method or pause hour of their own", () => {
    for (const file of ["lib/weekendWarning.ts", "app/loan/[address]/PauseWarning.tsx", "lib/weekendApi.ts"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|getDay|getUTCDay|Holiday|holiday|\b20:00\b|pauseHour/);
    }
  });
});
