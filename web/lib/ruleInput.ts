import { formatUnits, parseUnits } from "viem";

/**
 * The guard's bounds in hundredths of a health factor, read from the contract through the server (never typed
 * here): the trigger range, the least the target must sit above the trigger, and the largest target.
 */
export type RuleBounds = { minTrigger: number; maxTrigger: number; minTargetGap: number; maxTarget: number };

const HUNDREDTH_WAD = 10n ** 16n;

/** Hundredths from a contract value with 18 decimals. A bound off the 0.01 grid rounds toward the safe side: minimums up, maximums down. */
function hundredths(wad: bigint, round: "up" | "down"): number {
  const q = wad / HUNDREDTH_WAD;
  return Number(round === "up" && wad % HUNDREDTH_WAD !== 0n ? q + 1n : q);
}

export function boundsFromWad(w: { minTriggerWad: bigint; maxTriggerWad: bigint; minTargetGapWad: bigint; maxTargetWad: bigint }): RuleBounds {
  return {
    minTrigger: hundredths(w.minTriggerWad, "up"),
    maxTrigger: hundredths(w.maxTriggerWad, "down"),
    minTargetGap: hundredths(w.minTargetGapWad, "up"),
    maxTarget: hundredths(w.maxTargetWad, "down"),
  };
}

/** Starting values of the form, inside the bounds the contract allows today. */
export const DEFAULT_TRIGGER = 115;
export const DEFAULT_TARGET = 125;

/** A health factor input as a whole number of hundredths. Null when it has a third decimal or is not a plain number. */
export function parseHundredths(text: string): number | null {
  const m = /^(\d+)(?:\.(\d{1,2}))?$/.exec(text);
  if (!m) return null;
  return Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0"));
}

export function formatHundredths(h: number): string {
  return (h / 100).toFixed(2);
}

export function toWad(hundredths: number): bigint {
  return BigInt(hundredths) * 10n ** 16n;
}

export type RuleCheck = { ok: true } | { ok: false; field: "trigger" | "target"; message: string };

export function checkRule(trigger: number, target: number, b: RuleBounds): RuleCheck {
  if (trigger < b.minTrigger || trigger > b.maxTrigger) {
    return { ok: false, field: "trigger", message: `The trigger must be from ${formatHundredths(b.minTrigger)} to ${formatHundredths(b.maxTrigger)}.` };
  }
  if (target < trigger + b.minTargetGap || target > b.maxTarget) {
    return {
      ok: false,
      field: "target",
      message: `The target must be from ${formatHundredths(trigger + b.minTargetGap)} to ${formatHundredths(b.maxTarget)}.`,
    };
  }
  return { ok: true };
}

/**
 * R53: the trigger is above the health factor now, so protect can run at once. The health factor shown is
 * rounded down and the trigger sits on a 0.01 grid, so the trigger is above the real value exactly when it is
 * above the value shown.
 */
export function triggerAboveHealth(trigger: number, healthFactorShown: string | null): boolean {
  if (healthFactorShown === null) return false;
  const hf = parseHundredths(healthFactorShown);
  return hf !== null && trigger > hf;
}

/**
 * How far the guarded stock may fall from now before the health factor reaches `trigger`, in whole percent rounded down. It holds only
 * when that stock is the only collateral: the health factor then moves with its price. Null when the health factor is not known or is
 * not above the trigger. Exact integer math on hundredths: floor(100 x (1 - trigger / health factor)).
 */
export function fallToTrigger(trigger: number, healthFactorShown: string | null): number | null {
  if (healthFactorShown === null) return null;
  const hf = parseHundredths(healthFactorShown);
  if (hf === null || trigger >= hf) return null;
  return Number((100n * BigInt(hf - trigger)) / BigInt(hf));
}

/** The default allowance is all the guarded stock supplied. */
export function defaultAllowance(supplied: bigint, decimals: number): string {
  return formatUnits(supplied, decimals);
}

/** An allowance in token units; null for zero, a negative, text or too many decimals. */
export function parseAllowance(text: string, decimals: number): bigint | null {
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const [, frac = ""] = text.split(".");
  if (frac.length > decimals) return null;
  const units = parseUnits(text, decimals);
  return units > 0n ? units : null;
}
