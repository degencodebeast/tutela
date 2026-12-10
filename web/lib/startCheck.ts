import { readSharedConfig } from "./sharedConfig";

/**
 * Reads the chosen config once at server start. On any fault it calls `stop` with the message, so the server never serves
 * with a bad choice.
 */
export async function checkConfigAtStart(env: Record<string, string | undefined>, stop: (message: string) => void): Promise<void> {
  try {
    await readSharedConfig(env);
  } catch (error) {
    stop(error instanceof Error ? error.message : "the shared config cannot be read");
  }
}
