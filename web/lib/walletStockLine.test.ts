import { describe, expect, it } from "vitest";
import { walletStockLine } from "./walletStockLine";

const nv = { symbol: "NVDAc", decimals: 8 };

describe("the wallet's stock on the borrow screen", () => {
  it("with no wallet connected, asks for one and names the stock", () => {
    expect(walletStockLine({ ...nv, connected: false, canAct: false, balance: null })).toBe("Connect your wallet to see your NVDAc.");
  });
  it("with the loan's wallet connected, shows that wallet's balance", () => {
    expect(walletStockLine({ ...nv, connected: true, canAct: true, balance: 1_000_000_000n })).toBe("In your wallet: 10 NVDAc.");
    expect(walletStockLine({ ...nv, connected: true, canAct: true, balance: 0n })).toBe("In your wallet: 0 NVDAc.");
  });
  it("while the balance is read, or when the read fails, says so", () => {
    expect(walletStockLine({ ...nv, connected: true, canAct: true, balance: null })).toBe("Loading your NVDAc balance.");
    expect(walletStockLine({ ...nv, connected: true, canAct: true, balance: "error" })).toBe("We couldn't load your NVDAc balance. Reload the page.");
  });
  it("with another wallet, or another network, never says to connect: it says which wallet shows it", () => {
    expect(walletStockLine({ ...nv, connected: true, canAct: false, balance: null })).toBe("Your NVDAc balance shows when the wallet that owns this loan is connected on Base.");
  });
  it("never shows the old broken sentence", () => {
    for (const connected of [true, false])
      for (const canAct of [true, false])
        for (const balance of [null, 5n, "error" as const]) expect(walletStockLine({ ...nv, connected, canAct, balance })).not.toMatch(/unknown until/);
  });
});
