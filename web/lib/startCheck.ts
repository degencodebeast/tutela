import { CONFIGS, readSharedConfig } from "./sharedConfig";
import { parseWaitlistUrl } from "./waitlistUrl";

/**
 * Reads the chosen config once at server start. It also checks the waitlist link in both files, so a bad link stops the server
 * even when the other file is the one in use. On any fault it calls `stop` with the message, so the server never serves with a bad choice.
 */
export async function checkConfigAtStart(
  env: Record<string, string | undefined>,
  stop: (message: string) => void,
  configs: Record<string, { waitlistUrl?: unknown }> = CONFIGS,
): Promise<void> {
  try {
    await readSharedConfig(env);
    for (const [file, config] of Object.entries(configs)) parseWaitlistUrl(config.waitlistUrl, file);
  } catch (error) {
    stop(error instanceof Error ? error.message : "the shared config cannot be read");
  }
}
