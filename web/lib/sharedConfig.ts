// The build imports both files, so a missing file stops `next build`, never a request. Imports are bundled; nothing is read by path.
import forkFile from "../../config/tutela.json";
import mainnetFile from "../../config/tutela.mainnet.json";
import { parseWaitlistUrl } from "./waitlistUrl";

export type Mode = "fork" | "mainnet";

/** The fixed list of repository paths that TUTELA_CONFIG may name. The first is the default (the fork). */
export const CONFIG_PATHS = ["config/tutela.json", "config/tutela.mainnet.json"] as const;

/**
 * Picks the shared config file from TUTELA_CONFIG, the same variable the Go server reads. Unset gives
 * the fork file; set but empty is refused. A value outside the list stops the process; it is never used as a file path.
 */
export function selectConfigPath(env: Record<string, string | undefined>): (typeof CONFIG_PATHS)[number] {
  const value = env.TUTELA_CONFIG;
  if (value === undefined) return CONFIG_PATHS[0];
  if (value === "") throw new Error(`TUTELA_CONFIG is set but empty; unset it to use ${CONFIG_PATHS[0]}`);
  const match = CONFIG_PATHS.find((p) => p === value);
  if (match === undefined) throw new Error(`TUTELA_CONFIG must be one of ${CONFIG_PATHS.join(", ")}`);
  return match;
}

export type SharedConfig = {
  mode: Mode;
  /** The fork label. Empty on mainnet. */
  forkLabel: string;
  /** False while no guard is deployed: the page then shows no control that looks live. */
  guardDeployed: boolean;
  /** The request header in which the page host (Vercel) sets the visitor's country. Read only by the page server. */
  countryHeader: string;
  builderCode: { value: string; isTestValue: boolean };
  /** The Tally form link, or "" when no waitlist section is shown. */
  waitlistUrl: string;
};

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** The fork config's Builder Code. A mainnet config may not carry it, whatever its isTestValue flag. */
export const TEST_BUILDER_CODE = "bc_tutela_test";

/** Both shared config files, keyed by the repository path that TUTELA_CONFIG names. */
export const CONFIGS = {
  "config/tutela.json": forkFile,
  "config/tutela.mainnet.json": mainnetFile,
} satisfies Record<(typeof CONFIG_PATHS)[number], unknown>;

/** Checks one config file's shape and turns it into what the page needs. */
export function parseSharedConfig(raw: unknown, file: string): SharedConfig {
  if (!isRecord(raw) || !isRecord(raw.builderCode)) throw new Error(`${file} has the wrong shape`);
  const { mode } = raw;
  if (mode !== "fork" && mode !== "mainnet") throw new Error(`unknown mode ${String(mode)}`);
  const { countryHeader } = raw;
  if (typeof countryHeader !== "string" || countryHeader === "") {
    throw new Error(`${file} needs countryHeader`);
  }
  const { value, isTestValue } = raw.builderCode;
  if (typeof value !== "string" || typeof isTestValue !== "boolean") throw new Error(`${file} has the wrong shape`);
  if (mode === "mainnet" && (isTestValue || value === TEST_BUILDER_CODE)) throw new Error(`a mainnet config may not carry the test Builder Code (${file})`);
  // A fork config needs the fork label. A mainnet config has no fork block and no label.
  let forkLabel = "";
  if (mode === "fork") {
    if (!isRecord(raw.fork) || typeof raw.fork.label !== "string") throw new Error(`${file} has the wrong shape`);
    forkLabel = raw.fork.label;
  }
  const guardDeployed = typeof raw.deployment === "string" && raw.deployment !== "";
  if (mode === "fork" && !guardDeployed) throw new Error(`${file} needs a deployment in fork mode`);
  const waitlistUrl = parseWaitlistUrl(raw.waitlistUrl, file);
  return { mode, forkLabel, guardDeployed, countryHeader, builderCode: { value, isTestValue }, waitlistUrl };
}

/** The shared config that TUTELA_CONFIG picks (default config/tutela.json), the config the server, page and keeper share. Server side only. */
export async function readSharedConfig(env: Record<string, string | undefined> = process.env): Promise<SharedConfig> {
  const file = selectConfigPath(env);
  return parseSharedConfig(CONFIGS[file], file);
}
