import { formatUnits, parseUnits } from "viem";

/** Contract bounds (TutelaGuard): trigger 1.12 to 1.35, target at least 0.05 above the trigger and at most 1.6. */
export const MIN_TRIGGER = 112;
export const MAX_TRIGGER = 135;
export const MIN_TARGET_GAP = 5;
export const MAX_TARGET = 160;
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

export function checkRule(trigger: number, target: number): RuleCheck {
  if (trigger < MIN_TRIGGER || trigger > MAX_TRIGGER) {
    return { ok: false, field: "trigger", message: `The trigger must be from ${formatHundredths(MIN_TRIGGER)} to ${formatHundredths(MAX_TRIGGER)}.` };
  }
  if (target < trigger + MIN_TARGET_GAP || target > MAX_TARGET) {
    return {
      ok: false,
      field: "target",
      message: `The target must be from ${formatHundredths(trigger + MIN_TARGET_GAP)} to ${formatHundredths(MAX_TARGET)}.`,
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
