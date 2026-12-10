import { describe, expect, it } from "vitest";
import { testWalletRefusal, walletDriver } from "./walletDriver";

describe("which wallet connection a build uses", () => {
  it("uses Privy with its app id", () => {
    expect(walletDriver({ appId: "app-1" })).toEqual({ kind: "privy", appId: "app-1" });
  });
  it("has no connection, and says so, when the app id is unset or blank", () => {
    expect(walletDriver({})).toEqual({ kind: "none" });
    expect(walletDriver({ appId: "  " })).toEqual({ kind: "none" });
  });
  it("uses the injected test wallets only when the test build flag is exactly 1, whatever the app id", () => {
    expect(walletDriver({ testWallet: "1", appId: "app-1" })).toEqual({ kind: "test" });
    expect(walletDriver({ testWallet: "true", appId: "app-1" })).toEqual({ kind: "privy", appId: "app-1" });
    expect(walletDriver({ testWallet: "0" })).toEqual({ kind: "none" });
  });
});

describe("a production build can never take the test wallets", () => {
  it("refuses the flag with the mainnet config", () => {
    expect(testWalletRefusal({ testWallet: "1", config: "config/tutela.mainnet.json" })).toMatch(/test wallet/);
  });
  it("refuses the flag on a Vercel production or preview build", () => {
    expect(testWalletRefusal({ testWallet: "1", vercelEnv: "production" })).toMatch(/test wallet/);
    expect(testWalletRefusal({ testWallet: "1", vercelEnv: "preview" })).toMatch(/test wallet/);
  });
  it("refuses the flag when VERCEL is set at all", () => {
    expect(testWalletRefusal({ testWallet: "1", vercel: "1" })).toMatch(/test wallet/);
  });
  it("refuses the flag when the server runs the mainnet config", () => {
    expect(testWalletRefusal({ testWallet: "1", mode: "mainnet" })).toMatch(/test wallet/);
  });
  it("allows the flag with the fork config on this computer, and allows anything without the flag", () => {
    expect(testWalletRefusal({ testWallet: "1" })).toBeNull();
    expect(testWalletRefusal({ testWallet: "1", config: "config/tutela.json", mode: "fork" })).toBeNull();
    expect(testWalletRefusal({ config: "config/tutela.mainnet.json", vercelEnv: "production", mode: "mainnet" })).toBeNull();
  });
});
