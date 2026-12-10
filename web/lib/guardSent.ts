import type { SentTx } from "./flows";
import type { GuardChange } from "./guardLive";
import { isRecord, parseSentTx } from "./sentTx";

/** What a flow of the guard panel does when its transaction went through. */
export type GuardFlowEnd =
  | { flow: "setup" }
  /** `restart`: the rule that the setup form is filled with again. */
  | { flow: "turnOff"; restart: { reserveId: number; symbol: string; trigger: string; target: string } | null }
  | { flow: "topUp"; allowance: string }
  /** Hundredths. `raised`: the warning's button opened the form. */
  | { flow: "changeRule"; trigger: number; target: number; raised: boolean };

/** A sent transaction of the guard panel whose result is not known yet, and when it was sent. `id`: the send that kept it. */
export type GuardSent = { id: string; end: GuardFlowEnd; sent: SentTx; at: number };

/** The transactions that turn the guard on or off: the page's claim about the guard depends on them. */
export function switchesGuard(flow: GuardFlowEnd["flow"]): boolean {
  return flow === "setup" || flow === "turnOff";
}

function parseEnd(v: unknown): GuardFlowEnd | null {
  if (!isRecord(v)) return null;
  if (v.flow === "setup") return { flow: "setup" };
  if (v.flow === "topUp") return typeof v.allowance === "string" ? { flow: "topUp", allowance: v.allowance } : null;
  if (v.flow === "changeRule") {
    const { trigger, target, raised } = v;
    return typeof trigger === "number" && typeof target === "number" && typeof raised === "boolean" ? { flow: "changeRule", trigger, target, raised } : null;
  }
  if (v.flow !== "turnOff") return null;
  if (v.restart === null) return { flow: "turnOff", restart: null };
  if (!isRecord(v.restart)) return null;
  const { reserveId, symbol, trigger, target } = v.restart;
  if (typeof reserveId !== "number" || typeof symbol !== "string" || typeof trigger !== "string" || typeof target !== "string") return null;
  return { flow: "turnOff", restart: { reserveId, symbol, trigger, target } };
}

/** What the browser kept, or null when it is not that. */
export function parseGuardSent(v: unknown): GuardSent | null {
  if (!isRecord(v) || typeof v.at !== "number") return null;
  const end = parseEnd(v.end);
  const sent = parseSentTx(v.sent);
  return end && sent ? { id: typeof v.id === "string" ? v.id : "", end, sent, at: v.at } : null;
}

export function parseGuardChange(v: unknown): GuardChange | null {
  return isRecord(v) && typeof v.wantsActive === "boolean" && typeof v.at === "number" ? { wantsActive: v.wantsActive, at: v.at } : null;
}
