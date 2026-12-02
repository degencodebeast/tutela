import { readFile } from "node:fs/promises";
import path from "node:path";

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
};

export function repoRoot(): string {
  return process.env.TUTELA_ROOT ?? path.join(process.cwd(), "..");
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Reads the shared config file that TUTELA_CONFIG picks (default config/tutela.json), the config the server, page and keeper share. Server side only. */
export async function readSharedConfig(): Promise<SharedConfig> {
  const file = selectConfigPath(process.env);
  const raw: unknown = JSON.parse(await readFile(path.join(repoRoot(), file), "utf8"));
  if (!isRecord(raw) || !isRecord(raw.builderCode)) throw new Error(`${file} has the wrong shape`);
  const { mode } = raw;
  if (mode !== "fork" && mode !== "mainnet") throw new Error(`unknown mode ${String(mode)}`);
  const { countryHeader } = raw;
  if (typeof countryHeader !== "string" || countryHeader === "") {
    throw new Error(`${file} needs countryHeader`);
  }
  const { value, isTestValue } = raw.builderCode;
  if (typeof value !== "string" || typeof isTestValue !== "boolean") throw new Error(`${file} has the wrong shape`);
  // A fork config needs the fork label. A mainnet config has no fork block and no label.
  let forkLabel = "";
  if (mode === "fork") {
    if (!isRecord(raw.fork) || typeof raw.fork.label !== "string") throw new Error(`${file} has the wrong shape`);
    forkLabel = raw.fork.label;
  }
  const guardDeployed = typeof raw.deployment === "string" && raw.deployment !== "";
  if (mode === "fork" && !guardDeployed) throw new Error(`${file} needs a deployment in fork mode`);
  return { mode, forkLabel, guardDeployed, countryHeader, builderCode: { value, isTestValue } };
}
