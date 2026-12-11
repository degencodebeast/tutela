import { describe, expect, it } from "vitest";
import { NO_DEBT, NO_DEBT_WAD_FROM, healthFactorFromWad, healthFactorText, isNoDebt } from "./healthFactorText";

// Aave's health factor for a position with no debt: type(uint256).max.
const MAX = 2n ** 256n - 1n;
// The same value as the server prints it today (two decimals, cut).
const MAX_SHOWN = "115792089237316195423570985008687907853269984665640564039457.58";

describe("one health factor text for the whole site", () => {
  it("reads No debt for type(uint256).max, from the wad or from the server's text", () => {
    expect(NO_DEBT).toBe("No debt");
    expect(healthFactorFromWad(MAX, 2)).toBe("No debt");
    expect(healthFactorFromWad(MAX, 4)).toBe("No debt");
    expect(healthFactorText(MAX_SHOWN)).toBe("No debt");
    expect(isNoDebt(MAX_SHOWN)).toBe(true);
  });
  it("reads No debt at and above the named ceiling, and a number below it", () => {
    expect(NO_DEBT_WAD_FROM).toBe(2n ** 255n);
    expect(healthFactorFromWad(NO_DEBT_WAD_FROM, 2)).toBe("No debt");
    expect(healthFactorFromWad(NO_DEBT_WAD_FROM - 1n, 2)).not.toBe("No debt");
  });
  it("keeps every real health factor as it is, cut and never rounded up", () => {
    expect(healthFactorText("1.31")).toBe("1.31");
    expect(healthFactorText("0.93")).toBe("0.93");
    expect(healthFactorText("2500000.00")).toBe("2500000.00");
    expect(healthFactorFromWad(1_259_999_999_999_999_999n, 2)).toBe("1.25");
    expect(healthFactorFromWad(1_259_999_999_999_999_999n, 4)).toBe("1.2599");
    expect(isNoDebt("1.31")).toBe(false);
  });
  it("reads No debt for a missing value", () => {
    expect(healthFactorText(null)).toBe("No debt");
  });
});
