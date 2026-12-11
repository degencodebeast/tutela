import { describe, expect, it } from "vitest";
import { maxFill } from "./maxFill";
import { parseAllowance } from "./ruleInput";

describe("maxFill", () => {
  it("fills the exact balance as a decimal string: 0.01921362 NVDAc with 8 decimals", () => {
    const m = maxFill(1_921_362n, 8, "NVDAc");
    expect(m).toEqual({ text: "0.01921362", label: "Use all 0.01921362 NVDAc" });
  });
  it("is exact for large and whole balances, never rounded, never a float", () => {
    expect(maxFill(123_456_789_012_345_678n, 8, "NVDAc")?.text).toBe("1234567890.12345678");
    expect(maxFill(1_000_000_000n, 8, "NVDAc")?.text).toBe("10");
    expect(maxFill(9_007_199_254_740_993n, 8, "NVDAc")?.text).toBe("90071992.54740993");
    expect(maxFill(1n, 8, "NVDAc")?.text).toBe("0.00000001");
  });
  it("gives text that the box's own validation reads back to the same units", () => {
    for (const units of [1n, 1_921_362n, 1_000_000_000n, 9_007_199_254_740_993n, 123_456_789_012_345_678n]) {
      const m = maxFill(units, 8, "NVDAc");
      expect(parseAllowance(m!.text, 8)).toBe(units);
    }
  });
  it("is exact for an 18-decimal token, and the box reads it back to the same units", () => {
    const units = 1_234_567_890_123_456_789n;
    const m = maxFill(units, 18, "WETHc");
    expect(m).toEqual({ text: "1.234567890123456789", label: "Use all 1.234567890123456789 WETHc" });
    expect(parseAllowance(m!.text, 18)).toBe(units);
    expect(maxFill(10n ** 18n, 18, "WETHc")?.text).toBe("1");
  });
  it("gives nothing for a zero, unknown or failed balance", () => {
    expect(maxFill(0n, 8, "NVDAc")).toBeNull();
    expect(maxFill(null, 8, "NVDAc")).toBeNull();
    expect(maxFill("error", 8, "NVDAc")).toBeNull();
  });
});
