import { describe, expect, it } from "vitest";
import { isWaitRefusal } from "./loanApi";

describe("isWaitRefusal", () => {
  it("counts InCooldown and WindowBudgetUsed as waits", () => {
    expect(isWaitRefusal("InCooldown(1795651425)")).toBe(true);
    expect(isWaitRefusal("WindowBudgetUsed(5000000, 217916000000, 217916000000)")).toBe(true);
  });
  it("does not count another refusal", () => {
    expect(isWaitRefusal("FeeAtCeiling(5, 25000)")).toBe(false);
    expect(isWaitRefusal("")).toBe(false);
  });
});
