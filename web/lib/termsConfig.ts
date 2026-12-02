import { readFile } from "node:fs/promises";
import path from "node:path";
import { repoRoot, selectConfigPath } from "./sharedConfig";
import type { GuardLimits, TermsInput } from "./staticPages";

const BASESCAN = "https://basescan.org";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

async function readJson(file: string): Promise<unknown> {
  return JSON.parse(await readFile(file, "utf8"));
}

function isBps(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

async function readLimits(root: string): Promise<GuardLimits> {
  const raw = await readJson(path.join(root, "docs", "guard-limits.json"));
  if (!isRecord(raw) || !isBps(raw.bandCeilingBps) || !isBps(raw.feeBps) || !isBps(raw.tipMaxBps)) {
    throw new Error("docs/guard-limits.json needs bandCeilingBps, feeBps and tipMaxBps as whole numbers");
  }
  return { bandCeilingBps: raw.bandCeilingBps, feeBps: raw.feeBps, tipMaxBps: raw.tipMaxBps };
}

/**
 * The address page of the deployed guard, only in mainnet mode and only for a well-formed address. In every
 * other case the plain Basescan home page, so a fork address or a bad value never reaches the link.
 */
async function readBasescanUrl(root: string): Promise<string> {
  // The same file choice as the page and the server (TUTELA_CONFIG). A value outside the list throws here.
  const configFile = selectConfigPath(process.env);
  try {
    const config = await readJson(path.join(root, configFile));
    if (!isRecord(config) || config.mode !== "mainnet" || typeof config.deployment !== "string") return BASESCAN;
    const deployment = await readJson(path.join(root, config.deployment));
    const guard = isRecord(deployment) ? deployment.guard : undefined;
    return typeof guard === "string" && /^0x[0-9a-fA-F]{40}$/.test(guard) ? `${BASESCAN}/address/${guard}` : BASESCAN;
  } catch {
    return BASESCAN;
  }
}

/** What the Terms page needs, read from the shared files. Server side only. */
export async function readTermsInput(root: string = repoRoot()): Promise<TermsInput> {
  return { basescanUrl: await readBasescanUrl(root), limits: await readLimits(root) };
}
