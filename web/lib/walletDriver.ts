/**
 * Which wallet connection a build uses. A live build uses Privy (wallet login only) with its public app id (read in siteWallet.ts); with
 * no app id the site still works and says that the wallet connection is not set up. A test build (TUTELA_TEST_WALLET=1, fork only) uses the
 * browser's own wallets (EIP-6963 and window.ethereum), because Privy needs its servers and the page tests inject their own wallet.
 */
export type WalletDriver = { kind: "test" } | { kind: "privy"; appId: string } | { kind: "none" };

export function walletDriver(e: { testWallet?: string; appId?: string }): WalletDriver {
  if (e.testWallet === "1") return { kind: "test" };
  const appId = e.appId?.trim() ?? "";
  return appId ? { kind: "privy", appId } : { kind: "none" };
}

/**
 * Why a build or a server must not run with the test wallets, or null when it may. They are for fork builds on this computer only: never
 * with the mainnet config, never on a Vercel build. next.config.ts stops the build, and the server start check stops the server.
 */
export function testWalletRefusal(e: { testWallet?: string; config?: string; vercel?: string; vercelEnv?: string; mode?: "fork" | "mainnet" }): string | null {
  if (e.testWallet !== "1") return null;
  if (e.config === "config/tutela.mainnet.json" || e.mode === "mainnet") return "TUTELA_TEST_WALLET=1 (the test wallet) is for fork builds only, never with the mainnet config";
  if (e.vercel || e.vercelEnv) return "TUTELA_TEST_WALLET=1 (the test wallet) is for fork builds on this computer only, never on Vercel";
  return null;
}
