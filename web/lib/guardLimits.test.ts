import { describe, expect, it } from "vitest";
import limitsFile from "../../docs/guard-limits.json";
import { limitsSummary } from "./guardLimits";
import { guardLimits } from "./termsConfig";

describe("limitsSummary", () => {
  it("shows each cap in its own place, so a swap of two fails", () => {
    expect(limitsSummary({ bandCeilingBps: 300, feeBps: 15, tipMaxBps: 250 })).toBe(
      "The guard may sell up to 3% below the market price. Fees are at most 0.15% of the amount repaid, plus a tip of at most 2.5% of the amount repaid to whoever runs protect.",
    );
  });
  it("reads the numbers of the shared file docs/guard-limits.json", () => {
    const file: Record<string, number> = limitsFile;
    const limits = guardLimits();
    expect(limits).toEqual({ bandCeilingBps: file.bandCeilingBps, feeBps: file.feeBps, tipMaxBps: file.tipMaxBps });
    const text = limitsSummary(limits);
    expect(text).toContain(`up to ${file.bandCeilingBps! / 100}% below`);
    expect(text).toContain(`Fees are at most ${file.feeBps! / 100}% `);
    expect(text).toContain(`a tip of at most ${file.tipMaxBps! / 100}% `);
  });
});
