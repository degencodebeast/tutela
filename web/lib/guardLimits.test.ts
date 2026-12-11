import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import limitsFile from "../../docs/guard-limits.json";
import { BUDGET_WINDOW_MINUTES, FULL_COOLDOWN_MINUTES } from "./guardLimits";
import { payLines } from "./setupCopy";
import { guardLimits } from "./termsConfig";

describe("the guard caps on the loan page", () => {
  it("shows each cap in its own place, so a swap of two fails", () => {
    expect(payLines({ bandCeilingBps: 300, feeBps: 15, tipMaxBps: 250 })).toEqual([
      "Tutela's fee: up to 0.15% of the amount repaid",
      "Tip to whoever runs the rescue: up to 2.5% of the amount repaid",
      "The stock may sell for up to 3% below the market price",
    ]);
  });
  it("reads the numbers of the shared file docs/guard-limits.json", () => {
    const file: Record<string, number> = limitsFile;
    const limits = guardLimits();
    expect(limits).toEqual({ bandCeilingBps: file.bandCeilingBps, feeBps: file.feeBps, tipMaxBps: file.tipMaxBps });
    const [fee, tip, band] = payLines(limits);
    expect(fee).toContain(`up to ${file.feeBps! / 100}% `);
    expect(tip).toContain(`up to ${file.tipMaxBps! / 100}% `);
    expect(band).toContain(`up to ${file.bandCeilingBps! / 100}% below`);
  });
});

describe("the guard's waits the page names", () => {
  it("are the contract's own constants", () => {
    const sol = readFileSync(path.resolve(__dirname, "../../contracts/src/TutelaGuard.sol"), "utf8");
    expect(Number(/FULL_COOLDOWN = (\d+) minutes;/.exec(sol)?.[1])).toBe(FULL_COOLDOWN_MINUTES);
    expect(Number(/BUDGET_WINDOW = (\d+) minutes;/.exec(sol)?.[1])).toBe(BUDGET_WINDOW_MINUTES);
  });
});
