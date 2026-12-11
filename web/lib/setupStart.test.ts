import { describe, expect, it } from "vitest";
import { SETUP_START_LABEL, setupStart } from "./setupStart";

describe("setupStart: the button that starts guard setup", () => {
  it("always reads Turn on the guard", () => {
    expect(SETUP_START_LABEL).toBe("Turn on the guard");
  });
  it("is on for a loan with stock and a connected wallet, with no reason", () => {
    expect(setupStart({ hasLoan: true, holdings: 1, walletReady: true })).toEqual({ canStart: true, reason: null });
  });
  it("asks for the wallet first", () => {
    expect(setupStart({ hasLoan: true, holdings: 1, walletReady: false })).toEqual({ canStart: false, reason: "Connect wallet to start." });
  });
  it("says why when the loan has no stock to sell", () => {
    expect(setupStart({ hasLoan: true, holdings: 0, walletReady: true })).toEqual({ canStart: false, reason: "This loan has no stock for the guard to sell." });
  });
  it("is off with no debt, whatever the wallet: there is nothing for the guard to protect", () => {
    expect(setupStart({ hasLoan: false, holdings: 1, walletReady: true })).toEqual({ canStart: false, reason: "No debt: the guard has nothing to protect." });
    expect(setupStart({ hasLoan: false, holdings: 1, walletReady: false }).canStart).toBe(false);
  });
});
