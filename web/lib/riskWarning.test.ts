import { describe, expect, it } from "vitest";
import { riskWarning } from "./riskWarning";

const base = { action: "borrow" as const, stockSymbol: "NVDAc", stockIsOnlyCollateral: false, guardTrigger: null };

describe("the risk warning above the Borrow and Withdraw buttons", () => {
  it("blocks under 1.40 and says why, with what to do", () => {
    expect(riskWarning({ ...base, after: "1.38" })).toEqual({
      blocked: true,
      title: "This amount is too risky",
      lines: ["Your health factor would fall to 1.38. This site stops at 1.40 to keep you further from liquidation.", "Borrow less or deposit more."],
    });
    expect(riskWarning({ ...base, action: "withdraw", after: "1.39" })?.lines[1]).toBe("Withdraw less.");
  });
  it("says the loan could be liquidated right away at or below 1.00", () => {
    expect(riskWarning({ ...base, after: "1.00" })).toEqual({ blocked: true, title: "This amount is too risky", lines: ["Your loan could be liquidated right away.", "Borrow less or deposit more."] });
    expect(riskWarning({ ...base, action: "withdraw", after: "0.87" })?.lines).toEqual(["Your loan could be liquidated right away.", "Withdraw less."]);
  });
  it("warns of little room from 1.40 up to 1.50, with the fall in the stock only when it is the only collateral", () => {
    expect(riskWarning({ ...base, after: "1.40" })).toEqual({
      blocked: false,
      title: "This leaves little room",
      lines: ["Your health factor would fall to 1.40. A price fall could put your loan at risk."],
    });
    // 1 - 1/1.45 = 0.3103..., cut to 31.
    expect(riskWarning({ ...base, after: "1.45", stockIsOnlyCollateral: true })?.lines).toEqual(["Your health factor would fall to 1.45. If NVDAc falls about 31%, your loan can be liquidated."]);
    // 1 - 1/1.50 = 0.3333..., cut to 33.
    expect(riskWarning({ ...base, after: "1.50", stockIsOnlyCollateral: true })?.lines[0]).toContain("falls about 33%");
  });
  it("adds the guard's trigger when the guard is on", () => {
    expect(riskWarning({ ...base, after: "1.42", guardTrigger: "1.15" })?.lines).toEqual([
      "Your health factor would fall to 1.42. A price fall could put your loan at risk.",
      "Tutela can step in below 1.15.",
    ]);
  });
  it("shows nothing above 1.50, while the number loads, or with no debt", () => {
    expect(riskWarning({ ...base, after: "1.51" })).toBeNull();
    expect(riskWarning({ ...base, after: null })).toBeNull();
    expect(riskWarning({ ...base, after: "No debt" })).toBeNull();
    expect(riskWarning({ ...base, after: "115792089237316195423570985008687907853269984665640564039457.58" })).toBeNull();
  });
});
