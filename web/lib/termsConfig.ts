// The build imports this file, so a missing or renamed limits file stops `next build`, never a request.
import limitsFile from "../../docs/guard-limits.json";
import { CONFIGS, selectConfigPath } from "./sharedConfig";
import type { GuardLimits, TermsInput } from "./staticPages";

const BASESCAN = "https://basescan.org";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** The guard caps the loan page shows, from the same imported file as the Terms page. */
export function guardLimits(): GuardLimits {
  return parseLimits(limitsFile);
}

function isBps(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

export function parseLimits(raw: unknown): GuardLimits {
  if (!isRecord(raw) || !isBps(raw.bandCeilingBps) || !isBps(raw.feeBps) || !isBps(raw.tipMaxBps)) {
    throw new Error("docs/guard-limits.json needs bandCeilingBps, feeBps and tipMaxBps as whole numbers");
  }
  return { bandCeilingBps: raw.bandCeilingBps, feeBps: raw.feeBps, tipMaxBps: raw.tipMaxBps };
}

/**
 * The address page of the deployed guard, only in mainnet mode and only for a well-formed address. In every
 * other case the plain Basescan home page, so a fork address or a bad value never reaches the link.
 */
export function basescanUrlFor(config: unknown, deployment: unknown): string {
  if (!isRecord(config) || config.mode !== "mainnet") return BASESCAN;
  const guard = isRecord(deployment) ? deployment.guard : undefined;
  return typeof guard === "string" && /^0x[0-9a-fA-F]{40}$/.test(guard) ? `${BASESCAN}/address/${guard}` : BASESCAN;
}

/**
 * The deployment file each config names, imported by the build. Empty until a mainnet guard is deployed: the
 * mainnet config has no deployment key yet, and no deployment file is imported for it (see the ticket that deploys it).
 */
const DEPLOYMENTS: Partial<Record<keyof typeof CONFIGS, unknown>> = {};

/** What the Terms page needs. The file choice is the page's and the server's (TUTELA_CONFIG). A value outside the list throws. Server side only. */
export async function readTermsInput(env: Record<string, string | undefined> = process.env): Promise<TermsInput> {
  const file = selectConfigPath(env);
  return { basescanUrl: basescanUrlFor(CONFIGS[file], DEPLOYMENTS[file]), limits: parseLimits(limitsFile) };
}
