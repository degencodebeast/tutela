import { describe, expect, it } from "vitest";
import { isWaitRefusal, parseLoanView } from "./loanApi";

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

describe("parseLoanView: a loan repaid in full", () => {
  const base = { address: "0x1111111111111111111111111111111111111111", mode: "fork", receipts: [], protectCheck: { wouldSucceed: false, revertReason: "RuleOff()" } };
  it("no debt with stock still supplied is its own kind, noDebt", () => {
    expect(parseLoanView({ ...base, hasLoan: false, hasCollateral: true, healthFactor: null }).kind).toBe("noDebt");
  });
  it("no debt and no stock stays noLoan, and a loan stays a loan", () => {
    expect(parseLoanView({ ...base, hasLoan: false, hasCollateral: false, healthFactor: null }).kind).toBe("noLoan");
    expect(parseLoanView({ ...base, hasLoan: true, hasCollateral: false, healthFactor: "1.10" }).kind).toBe("loan");
  });
  it("an older answer with no hasCollateral field is a noLoan", () => {
    expect(parseLoanView({ ...base, hasLoan: false, healthFactor: null }).kind).toBe("noLoan");
  });
});
