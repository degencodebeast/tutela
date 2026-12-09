import judgeData from "../../docs/judge/judge.json";
import { CONFIGS, selectConfigPath, type Mode } from "./sharedConfig";
import type { MainnetValues } from "./judgeLinks";

export type JudgeSources = MainnetValues & { repoUrl?: string };

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

/** The public repository address from the judge data: an https address, or nothing. File links appear only when it is set. */
export function repoUrlFrom(data: unknown): string | undefined {
  const v = isRecord(data) ? data.repoUrl : undefined;
  return typeof v === "string" && /^https:\/\/\S+$/.test(v) ? v.replace(/\/+$/, "") : undefined;
}

/** The file name (without .json) of a deployment record, only for a path inside config/deployments. */
export function deploymentName(path: unknown): string | null {
  if (typeof path !== "string") return null;
  return /^config\/deployments\/([a-z0-9-]+)\.json$/.exec(path)?.[1] ?? null;
}

/**
 * The mainnet values from what the repository holds. The guard comes from the deployment record the mainnet config names,
 * never from the fork record. The receipt comes from a recorded run on mainnet. A value of the wrong type gives nothing.
 */
export function judgeSourcesFrom(input: { mode: Mode; record: unknown; runs: unknown }): JudgeSources {
  const out: JudgeSources = {};
  if (input.mode !== "mainnet") return out;
  if (isRecord(input.record) && typeof input.record.guard === "string") out.guard = input.record.guard;
  const sources = isRecord(input.runs) && isRecord(input.runs.sources) ? Object.values(input.runs.sources) : [];
  for (const s of sources) {
    if (isRecord(s) && s.network === "mainnet" && isRecord(s.values) && typeof s.values.protectTx === "string" && /^0x[0-9a-fA-F]{64}$/.test(s.values.protectTx)) {
      out.protectTx = s.values.protectTx;
      break;
    }
  }
  return out;
}

/** A missing file is not an error: the value is not there yet, so its link stays hidden. */
async function optional<T>(load: () => Promise<{ default: T }>): Promise<T | undefined> {
  try {
    return (await load()).default;
  } catch {
    return undefined;
  }
}

function runsFileName(): string {
  return ["runs"].join("");
}

/** Reads the deployment record and the demo runs file through the build's own imports, never by path. */
export async function readJudgeSources(env: Record<string, string | undefined> = process.env): Promise<JudgeSources> {
  const raw: unknown = CONFIGS[selectConfigPath(env)];
  const mode = isRecord(raw) && raw.mode === "mainnet" ? "mainnet" : "fork";
  const repoUrl = repoUrlFrom(judgeData);
  const withRepo = (s: JudgeSources): JudgeSources => (repoUrl === undefined ? s : { ...s, repoUrl });
  if (mode !== "mainnet") return withRepo({});
  const name = deploymentName(isRecord(raw) ? raw.deployment : undefined);
  const record = name === null ? undefined : await optional(() => import(`../../config/deployments/${name}.json`));
  // The file name is a variable so the build still works while the runs file is absent; the build bundles every JSON file in that folder.
  const runs = await optional(() => import(`../../docs/demo/${runsFileName()}.json`));
  return withRepo(judgeSourcesFrom({ mode, record, runs }));
}
