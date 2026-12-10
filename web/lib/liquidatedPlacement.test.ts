import { describe, expect, it } from "vitest";
import { liquidatedPlacement, type LoanView } from "./loanApi";

const liquidation = { txHash: "0x1", blockNumber: 1, liquidator: "0x2", stockSymbol: "NVDAc", stockDecimals: 8, debtRepaid: 1n, collateralSeized: 2n, restoredPremiumRay: null };
const check = { kind: "wouldSucceed" as const };

describe("liquidatedPlacement", () => {
  it("a liquidated loan with no debt shows the panel first, above the health card", () => {
    const noDebt: LoanView = { kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation, protectCheck: check };
    expect(liquidatedPlacement(noDebt)).toBe("first");
  });
  it("a loan with debt again keeps the earlier note under the health card", () => {
    const open: LoanView = { kind: "loan", address: "0x1", mode: "fork", history: "complete", healthFactor: "1.30", receipts: [], liquidation, protectCheck: check };
    expect(liquidatedPlacement(open)).toBe("afterHealth");
  });
  it("no liquidation, or the no-loan view (which renders its own), has no placement", () => {
    expect(liquidatedPlacement({ kind: "noDebt", address: "0x1", mode: "fork", history: "complete", receipts: [], liquidation: null, protectCheck: check })).toBe("none");
    expect(liquidatedPlacement({ kind: "noLoan", address: "0x1", mode: "fork", history: "complete", liquidation, protectCheck: check })).toBe("none");
  });
});
