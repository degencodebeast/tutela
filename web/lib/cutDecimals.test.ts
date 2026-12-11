import { describe, expect, it } from "vitest";
import { cutDecimals } from "./cutDecimals";

describe("cutDecimals", () => {
  it("shortens to at most 4 decimals, cut down, never rounded up", () => {
    expect(cutDecimals(1_921_362n, 8, 4)).toBe("0.0192");
    expect(cutDecimals(1_999_999n, 8, 4)).toBe("0.0199");
    expect(cutDecimals(99_999_999n, 8, 4)).toBe("0.9999");
    expect(cutDecimals(123_456_789_012_345_678n, 8, 4)).toBe("1234567890.1234");
  });
  it("drops trailing zeros and shows whole numbers plain", () => {
    expect(cutDecimals(1_000_000_000n, 8, 4)).toBe("10");
    expect(cutDecimals(1_050_000_000n, 8, 4)).toBe("10.5");
    expect(cutDecimals(0n, 8, 4)).toBe("0");
  });
  it("says less than the smallest step when the cut would show zero", () => {
    expect(cutDecimals(1n, 8, 4)).toBe("less than 0.0001");
    expect(cutDecimals(9_999n, 8, 4)).toBe("less than 0.0001");
  });
});
