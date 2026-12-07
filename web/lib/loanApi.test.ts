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

describe("parseLoanView: a liquidation", () => {
  const base = { address: "0x1111111111111111111111111111111111111111", mode: "fork", receipts: [], protectCheck: { wouldSucceed: false, revertReason: "RuleOff()" } };
  const liquidation = {
    txHash: `0x${"ab".repeat(32)}`, blockNumber: 888, liquidator: "0x2222222222222222222222222222222222222222", stockSymbol: "NVDAc", stockDecimals: 8,
    debtRepaid: "807230000", collateralSeized: "784500000",
  };
  it("is parsed with each field its own value, in every kind", () => {
    for (const answer of [
      { ...base, hasLoan: false, hasCollateral: true, healthFactor: null },
      { ...base, hasLoan: false, hasCollateral: false, healthFactor: null },
      { ...base, hasLoan: true, hasCollateral: false, healthFactor: "1.24" },
    ]) {
      const view = parseLoanView({ ...answer, liquidation });
      expect(view.liquidation).toEqual({ ...liquidation, debtRepaid: 807230000n, collateralSeized: 784500000n });
    }
  });
  it("a null or missing liquidation is null", () => {
    expect(parseLoanView({ ...base, hasLoan: true, healthFactor: "1.10", liquidation: null }).liquidation).toBeNull();
    expect(parseLoanView({ ...base, hasLoan: true, healthFactor: "1.10" }).liquidation).toBeNull();
  });
  it("a bad liquidation is refused", () => {
    expect(() => parseLoanView({ ...base, hasLoan: true, healthFactor: "1.10", liquidation: { ...liquidation, debtRepaid: "x" } })).toThrow();
  });
});
