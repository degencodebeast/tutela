// One source for the deployed guard: the deployment file the shared config names. The build imports the files, so a missing file
// stops `next build`, never a request, and nothing is read by path.
import forkDeployment from "../../config/deployments/fork.json";
import mainnetDeployment from "../../config/deployments/mainnet.json";
import { CONFIGS, selectConfigPath } from "./sharedConfig";

/** Every deployment file a shared config may name, keyed by the repository path the config uses. */
export const DEPLOYMENT_FILES: Readonly<Record<string, unknown>> = {
  "config/deployments/fork.json": forkDeployment,
  "config/deployments/mainnet.json": mainnetDeployment,
};

/**
 * What a page may say about the guard address.
 * mainnet: a well-formed mainnet guard. none: the mainnet config names no deployment. fork: a test run, so no address.
 * unreadable: the config or the deployment record is bad, so the address is unknown (never "not deployed").
 */
export type GuardNote = { kind: "mainnet"; guard: string } | { kind: "none" } | { kind: "fork" } | { kind: "unreadable" };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** The deployment path a config names, or undefined when it names none. */
function namedDeployment(config: unknown): unknown {
  return isRecord(config) ? config.deployment : undefined;
}

/** The imported deployment record the config names, or undefined. */
export function deploymentFor(config: unknown, files: Readonly<Record<string, unknown>> = DEPLOYMENT_FILES): unknown {
  const name = namedDeployment(config);
  return typeof name === "string" ? files[name] : undefined;
}

/** The deployment paths that configs name but the build does not import. A test keeps this empty. */
export function missingDeploymentFiles(configs: readonly unknown[], files: Readonly<Record<string, unknown>>): string[] {
  const out: string[] = [];
  for (const config of configs) {
    const name = namedDeployment(config);
    if (typeof name === "string" && name !== "" && !(name in files)) out.push(name);
  }
  return out;
}

export function guardNoteFrom(config: unknown, files: Readonly<Record<string, unknown>>): GuardNote {
  if (!isRecord(config)) return { kind: "unreadable" };
  if (config.mode === "fork") return { kind: "fork" };
  if (config.mode !== "mainnet") return { kind: "unreadable" };
  const name = config.deployment;
  if (name === undefined || name === "") return { kind: "none" };
  const record = typeof name === "string" ? files[name] : undefined;
  const guard = isRecord(record) ? record.guard : undefined;
  return typeof guard === "string" && /^0x[0-9a-fA-F]{40}$/.test(guard) ? { kind: "mainnet", guard } : { kind: "unreadable" };
}

/** The note for the config TUTELA_CONFIG picks. Never throws: a bad value gives "unreadable". */
export function readGuardNote(env: Record<string, string | undefined> = process.env): GuardNote {
  try {
    return guardNoteFrom(CONFIGS[selectConfigPath(env)], DEPLOYMENT_FILES);
  } catch {
    return { kind: "unreadable" };
  }
}
