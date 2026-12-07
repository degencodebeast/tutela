import { describe, expect, it } from "vitest";
import { setupStart } from "./setupStart";

const holdings = [{ reserveId: 5 }];

describe("setupStart: the button that starts guard setup", () => {
  it("is on for a loan with stock and a connected wallet", () => {
    expect(setupStart({ hasLoan: true, holdings: 1, walletReady: true })).toEqual({ canStart: true, label: "Turn guard on" });
  });
  it("asks for the wallet first", () => {
    expect(setupStart({ hasLoan: true, holdings: holdings.length, walletReady: false })).toEqual({ canStart: false, label: "Connect your wallet to turn the guard on" });
  });
  it("is off with no debt, whatever the wallet: there is nothing for the guard to protect", () => {
    expect(setupStart({ hasLoan: false, holdings: 1, walletReady: true })).toEqual({ canStart: false, label: "No debt: the guard has nothing to protect" });
    expect(setupStart({ hasLoan: false, holdings: 1, walletReady: false }).canStart).toBe(false);
  });
});
