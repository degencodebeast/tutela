import type { Hex } from "viem";
import type { SentResult, SentTx } from "./flows";

/** A sent transaction is looked up every 5 s for two minutes, then once a minute, until its result is known. */
const LOOK_SOON_MS = 5_000;
const LOOK_SOON_TIMES = 24;
const LOOK_EVERY_MS = 60_000;

/** Looks until the result is known, says it once, and stops. Returns the stop. */
export function watchSent(look: () => Promise<SentResult>, onKnown: (result: Exclude<SentResult, "unknown">) => void): () => void {
  let looks = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(async () => {
      looks += 1;
      const result = await look();
      if (stopped) return;
      if (result === "unknown") next();
      else onKnown(result);
    }, looks < LOOK_SOON_TIMES ? LOOK_SOON_MS : LOOK_EVERY_MS);
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}

/** A transaction that did not run this long after it was sent most likely never will: Base makes a block every 0.2 s. */
const UNLOCK_AFTER_MS = 60_000;

/** Said when the user checked again, nothing was found and the page unlocked. */
export const UNLOCKED_TEXT = "This page read again and found no result for that transaction. You can send again. If the first one still runs later, both run.";

export type CheckedAgain =
  | { kind: "known"; result: "success" | "failed" }
  /** The read itself showed the result, and the page already shows it. */
  | { kind: "done" }
  | { kind: "unlock" }
  | { kind: "locked"; why: string };

/** The user asks again about a transaction whose result is not known (`at`: when it was sent). It may unlock the page, but only after a read that worked. */
export async function checkAgain(o: { look: () => Promise<SentResult>; readAgain: () => Promise<"known" | "read" | "failed">; at: number }): Promise<CheckedAgain> {
  const result = await o.look();
  if (result !== "unknown") return { kind: "known", result };
  const read = await o.readAgain();
  if (read === "known") return { kind: "done" };
  if (read === "failed") return { kind: "locked", why: "This page could not read again, so it stays locked. Check again later." };
  if (Date.now() - o.at < UNLOCK_AFTER_MS) return { kind: "locked", why: "There is no result yet. Check again one minute after you sent it." };
  return { kind: "unlock" };
}

export function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** A sent transaction that the browser kept, or null when it is not one. */
export function parseSentTx(raw: unknown): SentTx | null {
  if (!isRecord(raw) || (raw.step !== "approval" && raw.step !== "main")) return null;
  if (raw.hash === null) return typeof raw.reason === "string" ? { hash: null, reason: raw.reason, step: raw.step } : null;
  return typeof raw.hash === "string" && /^0x[0-9a-f]+$/i.test(raw.hash) ? { hash: raw.hash as Hex, step: raw.step } : null;
}
