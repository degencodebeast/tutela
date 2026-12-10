import { describe, expect, it } from "vitest";
import { STAGED_HF_MAX, STAGED_HF_MIN, STAGED_MARGIN_MAX, STAGED_MARGIN_MIN, healthFactorAboveTrigger, healthFactorInStagedRange, marginInStagedRange, parseReceiptHealthFactor } from "../e2e/stagedHealth";

describe("the staged loan health factor range", () => {
  it("holds the shown value at staging and after the interest drift of a few minutes", () => {
    for (const shown of ["1.10", "1.09", "1.11"]) expect(healthFactorInStagedRange(shown), shown).toBe(true);
  });

  it("rejects a value outside the range and text that is not a health factor", () => {
    for (const shown of ["1.08", "1.12", "1.15", "1.25", "0.99", "", "none", null]) expect(healthFactorInStagedRange(shown), String(shown)).toBe(false);
  });

  it("keeps the range one percent either side of 1.10", () => {
    expect([STAGED_HF_MIN, STAGED_HF_MAX]).toEqual([1.09, 1.11]);
  });

  it("reads the health factor after of the receipt line, not the block number or the hash", () => {
    const line = "Receipt: protect run by 0x70997970C51812dc3A010C7d01b50e0d17dc79C8, health factor after 1.25, block 62300123, transaction 0xabc";
    expect(parseReceiptHealthFactor(line)).toBe("1.25");
    expect(parseReceiptHealthFactor("Receipt: no health factor here")).toBeNull();
    expect(parseReceiptHealthFactor("Receipt: protect run by 0xabc at health factor 1.10, block 1")).toBeNull();
  });

  it("holds a receipt health factor after above the trigger and refuses one at or under it", () => {
    for (const shown of ["1.16", "1.25", "1.30"]) expect(healthFactorAboveTrigger(shown), shown).toBe(true);
    for (const shown of ["1.15", "1.10", "0.99", "", "none", null]) expect(healthFactorAboveTrigger(shown), String(shown)).toBe(false);
  });

  it("gives the margin range from the health factor range, and the staged 9.5 percent is inside it", () => {
    expect([STAGED_MARGIN_MIN, STAGED_MARGIN_MAX]).toEqual([8.2, 9.9]);
    for (const shown of ["9.5", "9.4", "9.0", "8.2", "9.9"]) expect(marginInStagedRange(shown), shown).toBe(true);
    for (const shown of ["8.1", "10.0", "13.0", "9", "", null]) expect(marginInStagedRange(shown), String(shown)).toBe(false);
  });
});
