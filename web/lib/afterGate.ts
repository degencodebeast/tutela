/** `maxBorrow` is, for a borrow question, the most USDC units to borrow that keep the health factor at the Safe max level (the server gives it with the same read). */
export type After = { now: string; after: string | null; allowed: boolean; maxBorrow?: bigint; stockIsOnlyCollateral?: true };

/** What the page asked the server for: one action, one reserve, one exact amount in token units. */
export type AfterKey = string;
export const afterKey = (action: "repay" | "withdraw", reserve: number, units: bigint): AfterKey => `${action}:${reserve}:${units}`;

/** A read and the exact question it answered. A read for another question never counts. */
export type AfterRead = { key: AfterKey; result: After | "error" };

export type Gate = { ok: true; reason: null } | { ok: false; reason: string | null };

/**
 * May the button run? Only when the read on screen answers the amount in the box now and says allowed. While a
 * read is pending (the read on screen is for an older amount), or after a failed read, the button stays off with
 * a plain reason. `current` is null while nothing valid is typed.
 */
const BELOW_LIMIT = "This would take your health factor below 1.40.";
/** Said when a withdraw would end under the page limit. */
export const WITHDRAW_LIMIT_TEXT = `${BELOW_LIMIT} Withdraw less.`;
/** Said when a borrow would end under the page limit. */
export const BORROW_LIMIT_TEXT = `${BELOW_LIMIT} Borrow less or deposit more.`;
/** Said when the new health factor could not be read. */
export const AFTER_ERROR_TEXT = "We couldn't work out your new health factor. Try again.";

export function gateAfter(read: AfterRead | null, current: AfterKey | null, limitReason = WITHDRAW_LIMIT_TEXT): Gate {
  if (current === null) return { ok: false, reason: null };
  if (read === null || read.key !== current) return { ok: false, reason: "Working out your new health factor." };
  if (read.result === "error") return { ok: false, reason: AFTER_ERROR_TEXT };
  if (!read.result.allowed) return { ok: false, reason: limitReason };
  return { ok: true, reason: null };
}

/** Reads the body of the page server's /api/after answer. "error" for a body of the wrong shape. */
export function parseAfterBody(body: unknown): After | "error" {
  if (typeof body !== "object" || body === null) return "error";
  const b = body as { now?: unknown; after?: unknown; allowed?: unknown; maxBorrow?: unknown; stockIsOnlyCollateral?: unknown };
  if (typeof b.now !== "string" || typeof b.allowed !== "boolean") return "error";
  const out: After = { now: b.now, after: typeof b.after === "string" ? b.after : null, allowed: b.allowed };
  if (typeof b.maxBorrow === "string" && /^\d+$/.test(b.maxBorrow)) out.maxBorrow = BigInt(b.maxBorrow);
  if (b.stockIsOnlyCollateral === true) out.stockIsOnlyCollateral = true;
  return out;
}

/** The last check before a withdraw is sent: a fresh read for the amount being sent. */
export async function confirmBeforeSend(read: () => Promise<After | "error">, limitReason?: string): Promise<Gate> {
  const result = await read();
  if (result === "error") return { ok: false, reason: "We couldn't work out your new health factor. Nothing was sent." };
  if (!result.allowed) return { ok: false, reason: `${limitReason ?? BELOW_LIMIT} Nothing was sent.` };
  return { ok: true, reason: null };
}
