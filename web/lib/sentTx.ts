import type { Hex } from "viem";
import type { Eip1193, SentResult, SentTx } from "./flows";
import { ageOf } from "./guardLive";

/** A sent transaction is looked up every 5 s for two minutes, then once a minute, until its result is known. */
const LOOK_SOON_MS = 5_000;
const LOOK_SOON_TIMES = 24;
const LOOK_EVERY_MS = 60_000;

/** Looks until the result is known, says it once, and stops. Returns the stop. */
export function watchSent(look: () => Promise<SentResult>, onKnown: (result: "success" | "failed") => void): () => void {
  let looks = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(async () => {
      looks += 1;
      const result = await look();
      if (stopped) return;
      if (result === "unknown" || result === "notFound") next();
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

/** Said when the user unlocked the page without a result. */
export const UNLOCKED_ANYWAY_TEXT = "This page is unlocked, but it does not know what happened to that transaction. If you send again and the first one runs too, both run.";

export type CheckedAgain =
  | { kind: "known"; result: "success" | "failed" }
  /** The read itself showed the result, and the page already shows it. */
  | { kind: "done" }
  | { kind: "unlock" }
  | { kind: "locked"; why: string };

/** What reading the loan again showed. "unchanged": the figure that the transaction changes is as it was before. */
export type ReadAgain = "known" | "read" | "unchanged" | "failed";

/**
 * The user asks again about a transaction whose result is not known (`at`: when it was sent). It unlocks the page only when a working node
 * does not know the transaction or, with no hash to ask for, when the loan did not change. Where a second run
 * harms (`harms`: a borrow, a withdrawal) it needs both: a transaction that was sped up in the wallet runs under another hash, and the first
 * one is then not known to any node. A lookup that did not work proves nothing.
 */
export async function checkAgain(o: { look: () => Promise<SentResult>; readAgain: () => Promise<ReadAgain>; at: number; hasHash: boolean; harms: boolean }): Promise<CheckedAgain> {
  const result = await o.look();
  if (result === "success" || result === "failed") return { kind: "known", result };
  const read = await o.readAgain();
  if (read === "known") return { kind: "done" };
  if (read === "failed") return { kind: "locked", why: "This page could not read again, so it stays locked. Check again later." };
  const gone = !o.hasHash || result === "notFound";
  const unchanged = read === "unchanged" || (o.hasHash && !o.harms);
  if (!gone || !unchanged) return { kind: "locked", why: "This page could not check whether it ran, so it stays locked." };
  if (ageOf(o.at) < UNLOCK_AFTER_MS) return { kind: "locked", why: "There is no result yet. Check again one minute after you sent it." };
  return { kind: "unlock" };
}

/** The figure did not rise by anything like `amount`: a little interest at most. A fall says nothing, as something else moved it. */
export function didNotMove(before: bigint, now: bigint, amount: bigint): boolean {
  return now >= before && (now - before) * 100n <= amount;
}

/**
 * Kept while the wallet asks the user to approve a send: if the page goes away (a reload) before the wallet answers, the transaction may
 * still go out with no hash known to the page. The page that comes back shows it like a send that gave no answer.
 */
export function askingNote(step: SentTx["step"]): SentTx {
  return { hash: null, reason: "this page was left while your wallet asked you to approve it", step };
}

/** The user stopped waiting for the wallet: there is no hash, and the transaction may still be sent. */
export const NO_ANSWER: SentTx = { hash: null, reason: "it gave no answer", step: "main" };

/** Names one send, so that a send which ends late never ends the lock of a newer one. */
export function newSendId(): string {
  return Math.random().toString(36).slice(2);
}

/** A wallet that refuses to send once the user stopped waiting, so nothing goes out behind their back. */
export function untilStopped(provider: Eip1193, stopped: () => boolean): Eip1193 {
  return {
    request: async (a) => {
      if (stopped() && a.method.endsWith("_sendTransaction")) throw Object.assign(new Error("stopped"), { code: 4001 });
      return provider.request(a);
    },
  };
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
