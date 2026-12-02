import { checkRule, parseHundredths, type RuleBounds } from "./ruleInput";

/** What the loan page needs for the Friday warning: the next pause's times and the health factor at the weekend estimate. */
export type WeekendWarning = { paused: boolean; pauseStart: string; pauseEnd: string; healthFactorAtEstimate: string };

/** The estimate is warned about when it is under the trigger plus this, in hundredths. */
const WARN_MARGIN = 5;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function timeText(v: Record<string, unknown>, key: string): string {
  const value = v[key];
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new Error(`bad server response: ${key}`);
  return value;
}

/**
 * Reads the warning data from the server's /api/weekend answer. The server decides the window (from 24 h before a
 * feed pause until it ends): the page computes no calendar. Null outside the window, with no loan or with no estimate.
 */
export function parseWeekendWarning(raw: unknown): WeekendWarning | null {
  if (!isRecord(raw) || typeof raw.hasLoan !== "boolean" || typeof raw.warningWindow !== "boolean") throw new Error("bad server response");
  if (!raw.warningWindow || !raw.hasLoan) return null;
  const pauseStart = timeText(raw, "pauseStart");
  const pauseEnd = timeText(raw, "pauseEnd");
  const estimate = raw.healthFactorAtEstimate;
  if (estimate === null || estimate === undefined) return null;
  if (typeof estimate !== "string") throw new Error("bad server response: healthFactorAtEstimate");
  return { paused: raw.state === "paused", pauseStart, pauseEnd, healthFactorAtEstimate: estimate };
}

/** True when the health factor at the estimate is under the trigger plus 0.05 (both as shown, two decimals). */
export function warningApplies(healthFactorAtEstimate: string, trigger: string): boolean {
  const est = parseHundredths(healthFactorAtEstimate);
  const trig = parseHundredths(trigger);
  return est !== null && trig !== null && est < trig + WARN_MARGIN;
}

export type RaisePrefill = { kind: "raise"; trigger: number; target: number } | { kind: "none" };

/**
 * The values the "Raise my trigger" button fills in: the trigger is the lower of the estimate plus 0.05 and the
 * contract's largest trigger. The target stays the borrower's own when it still fits above the new trigger,
 * else it moves to the trigger plus the least gap. "none" when the new trigger would not be above the current
 * one (the button would lower or keep it), or the values fail the contract's bounds.
 */
export function raiseTriggerPrefill(
  healthFactorAtEstimate: string,
  rule: { trigger: string; target: string },
  bounds: RuleBounds,
): RaisePrefill {
  const est = parseHundredths(healthFactorAtEstimate);
  const current = parseHundredths(rule.trigger);
  const currentTarget = parseHundredths(rule.target);
  if (est === null || current === null || currentTarget === null) return { kind: "none" };
  const trigger = Math.min(est + WARN_MARGIN, bounds.maxTrigger);
  if (trigger <= current) return { kind: "none" };
  const target = Math.max(currentTarget, trigger + bounds.minTargetGap);
  if (!checkRule(trigger, target, bounds).ok) return { kind: "none" };
  return { kind: "raise", trigger, target };
}

const ET = "America/New_York";

/** "Friday 20:00 ET" for a time from the server; the calendar itself stays on the server. */
export function etText(iso: string): string {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: ET, weekday: "long" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: ET, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${day} ${time} ET`;
}

/** The warning's words. Numbers as the page shows them. Never says safe, guaranteed or insured. */
export function warningText(w: WeekendWarning, trigger: string): string {
  const pause = w.paused
    ? `Aave's stock prices are paused until ${etText(w.pauseEnd)}.`
    : `Aave's stock prices pause on ${etText(w.pauseStart)} and resume on ${etText(w.pauseEnd)}.`;
  return `${pause} At the weekend estimate your health factor is ${w.healthFactorAtEstimate}. Your trigger is ${trigger}. The guard cannot act inside the price jump when the market reopens.`;
}
