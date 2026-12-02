import { readFile } from "node:fs/promises";
import path from "node:path";

export type Mode = "fork" | "mainnet";

export type SharedConfig = {
  mode: Mode;
  forkLabel: string;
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

/** Reads config/tutela.json, the config the server, page and keeper share. Server side only. */
export async function readSharedConfig(): Promise<SharedConfig> {
  const raw: unknown = JSON.parse(await readFile(path.join(repoRoot(), "config", "tutela.json"), "utf8"));
  if (!isRecord(raw) || !isRecord(raw.fork) || !isRecord(raw.builderCode)) {
    throw new Error("config/tutela.json has the wrong shape");
  }
  const { mode } = raw;
  if (mode !== "fork" && mode !== "mainnet") throw new Error(`unknown mode ${String(mode)}`);
  const { label } = raw.fork;
  const { countryHeader } = raw;
  if (typeof countryHeader !== "string" || countryHeader === "") {
    throw new Error("config/tutela.json needs countryHeader");
  }
  const { value, isTestValue } = raw.builderCode;
  if (typeof label !== "string" || typeof value !== "string" || typeof isTestValue !== "boolean") {
    throw new Error("config/tutela.json has the wrong shape");
  }
  return { mode, forkLabel: label, countryHeader, builderCode: { value, isTestValue } };
}
