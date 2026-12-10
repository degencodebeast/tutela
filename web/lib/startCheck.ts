import { readSharedConfig } from "./sharedConfig";
import { testWalletRefusal } from "./walletDriver";

/**
 * Reads the chosen config once at server start. On any fault it calls `stop` with the message, so the server never serves
 * with a bad choice. A build with the test wallet never serves the mainnet config.
 */
export async function checkConfigAtStart(env: Record<string, string | undefined>, stop: (message: string) => void): Promise<void> {
  try {
    const config = await readSharedConfig(env);
    const refusal = testWalletRefusal({ testWallet: env.TUTELA_TEST_WALLET, vercel: env.VERCEL, vercelEnv: env.VERCEL_ENV, mode: config.mode });
    if (refusal) stop(refusal);
  } catch (error) {
    stop(error instanceof Error ? error.message : "the shared config cannot be read");
  }
}
