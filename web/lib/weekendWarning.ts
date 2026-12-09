import { formatUnits } from "viem";
import { checkRule, formatHundredths, parseHundredths, triggerAboveHealth, type RuleBounds } from "./ruleInput";
import type { ProtectPreview } from "./guardView";

/** The reopen stress: the loan's health factor with every stock collateral reserve lower by `percent`, as the server computed it. */
export type Stress = { percent: string; window: string; healthFactorStressed: string };

/**
 * What the loan page needs for the warning, all from the server: the pause's times, the server clock, the health factor
 * now, and the number the warning is about. Before the pause that is the stress; during it, the perp estimate.
 */
export type WeekendWarning = {
  paused: boolean;
  asOf: string;
  pauseStart: string;
  pauseEnd: string;
  healthFactorNow: string;
  healthFactorAtEstimate: string | null;
  stress: Stress | null;
};

/** The health factor the warning compares with the trigger, or null when the server gave none. */
export function warningBase(w: WeekendWarning): string | null {
  return w.paused ? w.healthFactorAtEstimate : (w.stress?.healthFactorStressed ?? null);
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function timeText(v: Record<string, unknown>, key: string): string {
  const value = v[key];
  if (typeof value !== "string" || Number.isNaN(Date.parse(value))) throw new Error(`bad server response: ${key}`);
  return value;
}

function strOrNull(v: Record<string, unknown>, key: string): string | null {
  const value = v[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`bad server response: ${key}`);
  return value;
}

/**
 * Reads the warning data from the server's /api/weekend answer. The server decides the window (from 24 h before a
 * feed pause until it ends): the page computes no calendar. Null outside the window, with no loan, or with no number to warn about.
 */
export function parseWeekendWarning(raw: unknown): WeekendWarning | null {
  if (!isRecord(raw) || typeof raw.hasLoan !== "boolean" || typeof raw.warningWindow !== "boolean") throw new Error("bad server response");
  if (!raw.warningWindow || !raw.hasLoan) return null;
  const healthFactorNow = strOrNull(raw, "healthFactor");
  if (healthFactorNow === null) throw new Error("bad server response: healthFactor");
  const stressed = strOrNull(raw, "healthFactorStressed");
  const percent = strOrNull(raw, "stressPercent");
  const window = strOrNull(raw, "stressWindow");
  const w: WeekendWarning = {
    paused: raw.state === "paused",
    asOf: timeText(raw, "asOf"),
    pauseStart: timeText(raw, "pauseStart"),
    pauseEnd: timeText(raw, "pauseEnd"),
    healthFactorNow,
    healthFactorAtEstimate: strOrNull(raw, "healthFactorAtEstimate"),
    stress: stressed !== null && percent !== null && window !== null ? { percent, window, healthFactorStressed: stressed } : null,
  };
  return warningBase(w) === null ? null : w;
}

/** True when the health factor the warning is about is under the trigger (both as shown, two decimals). */
export function warningApplies(w: WeekendWarning, trigger: string): boolean {
  const base = warningBase(w);
  const bh = base === null ? null : parseHundredths(base);
  const th = parseHundredths(trigger);
  return bh !== null && th !== null && bh < th;
}

/** The prefilled trigger sits this far above the live health factor, in hundredths. */
const PREFILL_MARGIN = 5;
/** The prefilled target is at least this far above the prefilled trigger, in hundredths. */
const TARGET_ABOVE_TRIGGER = 10;

export type RaisePrefill = { kind: "raise"; trigger: number; target: number } | { kind: "none" };

/** A percent text with up to two decimals ("2.62", "12.5", "3") in hundredths of a percent; null when it is not one. */
function percentToBps(text: string): number | null {
  return parseHundredths(text);
}

/**
 * The values the "Raise my trigger" button fills in. Trigger: the live health factor plus 0.05, at most the contract's
 * largest trigger. Target: the new trigger plus 0.10, or the smallest target that leaves the stressed health factor
 * (the target lowered by the stress) at or above the borrower's current trigger, whichever is higher, at most the
 * contract's largest target. "none" when the new trigger would not be above the current trigger or the live health
 * factor, or the values fail the contract's bounds. The stress formula treats all collateral as stock; USDC collateral
 * makes it cautious.
 */
export function raiseTriggerPrefill(w: WeekendWarning, rule: { trigger: string }, bounds: RuleBounds): RaisePrefill {
  const live = parseHundredths(w.healthFactorNow);
  const current = parseHundredths(rule.trigger);
  const stress = w.stress === null ? null : percentToBps(w.stress.percent);
  if (live === null || current === null || stress === null || stress >= 10_000) return { kind: "none" };
  const trigger = Math.min(live + PREFILL_MARGIN, bounds.maxTrigger);
  if (trigger <= current || trigger <= live) return { kind: "none" };
  // ceil2(current / (1 - stress)) in integers: current * 10000 / (10000 - stress), rounded up to a hundredth.
  const reach = Math.ceil((current * 10_000) / (10_000 - stress));
  const target = Math.min(Math.max(trigger + TARGET_ABOVE_TRIGGER, reach), bounds.maxTarget);
  if (!checkRule(trigger, target, bounds).ok) return { kind: "none" };
  return { kind: "raise", trigger, target };
}

/** True when a fall of the stress, applied at the health factor the target gives, still takes it under the current trigger. */
export function stressReachesTrigger(target: number, currentTrigger: string, stressPercent: string): boolean {
  const current = parseHundredths(currentTrigger);
  const stress = percentToBps(stressPercent);
  return current !== null && stress !== null && target * (10_000 - stress) < current * 10_000;
}

const ET = "America/New_York";

/** A time from the server written in New York time, with its weekday. The calendar stays on the server. */
export function etText(iso: string): string {
  const d = new Date(iso);
  const day = new Intl.DateTimeFormat("en-US", { timeZone: ET, weekday: "long" }).format(d);
  const time = new Intl.DateTimeFormat("en-GB", { timeZone: ET, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(d);
  return `${day} ${time} ET`;
}

/**
 * The warning's words (ticket text, word for word before the pause). Every number and time comes from the server. The
 * in-pause variant is a separate text: two sentences of the first one are untrue while the prices are paused.
 */
export function warningText(w: WeekendWarning, trigger: string): string {
  const s = w.stress;
  if (w.paused || s === null) {
    return `Aave's stock prices are paused until ${etText(w.pauseEnd)}. On weekend perp prices, your health factor would be about ${w.healthFactorAtEstimate ?? "unknown"}. This is an estimate, not Aave's number. Your trigger is ${trigger}. Aave's health factor does not change until the reopen, so the guard waits for it. If the reopen price passes your liquidation line in one update, a liquidator can act before the guard. Past moves do not limit future ones.`;
  }
  const text = `Aave's stock prices pause at ${etText(w.pauseStart)} and resume at ${etText(w.pauseEnd)}. Your health factor at ${etText(w.asOf)} is ${w.healthFactorNow}. If your stocks reopened ${s.percent}% lower (the largest reopen fall of any of the 8 stocks, ${s.window}), it would be ${s.healthFactorStressed}. Your trigger is ${trigger}. If the reopen price passes your liquidation line in one update, a liquidator can act before the guard. A higher trigger makes the guard act while prices are still live. Past moves do not limit future ones.`;
  const stressed = parseHundredths(s.healthFactorStressed);
  return stressed !== null && stressed < 100 ? `${text} After that fall, this loan could be liquidated at the reopen.` : text;
}

/** The line under the raise button when it cannot raise the trigger. */
export const NO_RAISE_TEXT = "Your current trigger is already above the estimate used here, so this button would not raise it.";

/**
 * What the new rule does, before the borrower signs. Above the health factor now, protect can run at once; the sale
 * size follows the target, so the target is shown. No amount: it depends on the market at that moment.
 */
export function raiseEffectText(o: { stock: string; trigger: number; target: number; healthFactorNow: string | null; feePercent: string }): string {
  if (triggerAboveHealth(o.trigger, o.healthFactorNow)) {
    return `This trigger is above your health factor now, so the guard will sell part of your ${o.stock} right away, for a fee of ${o.feePercent}% plus the sale price impact. The amount depends on the market at that moment. The sale aims at your new target ${formatHundredths(o.target)}.`;
  }
  return `The guard will act if your health factor falls below ${formatHundredths(o.trigger)} while prices are live.`;
}

/** Shown with the effect line when the target at the contract's limit still leaves the stress reaching the old trigger. */
export function stressStillReachesText(o: { stressPercent: string; currentTrigger: string; target: number }): string {
  return `At target ${formatHundredths(o.target)}, a fall of ${o.stressPercent}% could still take your health factor under your current trigger ${o.currentTrigger}.`;
}

/** Token units as a plain decimal with at most `places` decimals, cut (not rounded) and without trailing zeros. */
export function amountText(units: bigint, decimals: number, places: number): string {
  const [whole = "0", frac = ""] = formatUnits(units, decimals).split(".");
  const cut = frac.slice(0, places).replace(/0+$/, "");
  return cut === "" ? whole : `${whole}.${cut}`;
}

/**
 * The line shown after the new rule is confirmed and the page has read the guard again: the amount the guard's own
 * previewProtect gives for a protect now. Null when protect would not run (the receipts below show one that already did).
 */
export function afterSetRuleText(
  preview: ProtectPreview | null,
  stock: { symbol: string; decimals: number },
): string | null {
  if (preview === null) return null;
  return `Protect can run now: the guard would sell about ${amountText(preview.slice, stock.decimals, 4)} ${stock.symbol} to repay about ${amountText(preview.repay, 6, 2)} USDC. The amount depends on the market at that moment.`;
}

/** The line for a guarded stock Aave takes no new supply of: the guard's preview says the unsold rest of a protect goes to the borrower's wallet. */
export function restToWalletText(preview: ProtectPreview | null, symbol: string): string | null {
  if (preview === null || !preview.restToWallet) return null;
  return `Aave takes no new ${symbol} supply right now. Protect still repays, but the unsold ${symbol} goes to the borrower's wallet, not back into the loan.`;
}
