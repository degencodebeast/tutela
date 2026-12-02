export type After = { now: string; after: string | null; allowed: boolean };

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
export function gateAfter(read: AfterRead | null, current: AfterKey | null): Gate {
  if (current === null) return { ok: false, reason: null };
  if (read === null || read.key !== current) return { ok: false, reason: "Reading the health factor after." };
  if (read.result === "error") return { ok: false, reason: "The health factor after could not be read. Try again." };
  if (!read.result.allowed) return { ok: false, reason: "This would take your health factor under 1.4. Withdraw less." };
  return { ok: true, reason: null };
}

/** The last check before a withdraw is sent: a fresh read for the amount being sent. */
export async function confirmBeforeSend(read: () => Promise<After | "error">): Promise<Gate> {
  const result = await read();
  if (result === "error") return { ok: false, reason: "The health factor after could not be read. Nothing was sent." };
  if (!result.allowed) return { ok: false, reason: "This would take your health factor under 1.4. Nothing was sent." };
  return { ok: true, reason: null };
}
