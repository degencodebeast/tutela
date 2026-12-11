import { formatHundredths, parseHundredths } from "./ruleInput";

/*
 * Every risk sentence of the guard form, in one place. Facts only: no setting is called safe, recommended or best, and Tutela "can"
 * step in, never "will".
 */

/** The ends of the trigger slider. */
export const TRIGGER_LOWER = "Steps in later. More risk of liquidation.";
export const TRIGGER_HIGHER = "Steps in sooner. May sell after a small fall.";

/** The ends of the target slider. */
export const TARGET_LOWER = "Sells less. Leaves less room if the price keeps falling.";
export const TARGET_HIGHER = "Sells more. Leaves more room if the price keeps falling.";

/** Under the guard limit, only while it is below all the stock deposited. */
export const GUARD_LIMIT_LOW = "A low limit may not be enough to save your loan.";
/** The guard limit's higher column in the table. */
export const GUARD_LIMIT_HIGHER = "Lets Tutela sell more of the stock when it steps in.";

/** The closed box under the fields. */
export const RISK_TERMS_SUMMARY = "What do these mean?";
export const AFTER_TARGET_WAIT = "After the guard brings a loan back to its target, it waits 15 minutes before it can act again.";
export const LARGE_LOAN_STEPS = "A large loan may need more than one step-in.";
export const NO_SETTING_REMOVES_RISK = "No setting removes all risk.";

/** Where each slider is red (most liquidation risk) and where it is black, in hundredths. The target is red at its lowest allowed value. */
export const TRIGGER_RED_AT = 112;
export const TRIGGER_BLACK_AT = 135;
export const TARGET_BLACK_AT = 160;

const LIQUIDATION = 100;

/** The trigger's distance from liquidation at 1.00 and from the health factor now. */
export function triggerNote(trigger: number, healthFactorShown: string | null): string {
  const head = `${formatHundredths(trigger)} is ${formatHundredths(trigger - LIQUIDATION)} above liquidation at 1.00`;
  const hf = healthFactorShown === null ? null : parseHundredths(healthFactorShown);
  if (hf === null) return `${head}.`;
  if (hf === trigger) return `${head} and equal to your health factor now.`;
  const side = trigger < hf ? "below" : "above";
  return `${head} and ${formatHundredths(Math.abs(hf - trigger))} ${side} your health factor now, ${formatHundredths(hf)}.`;
}

/** How much of the ink colour the fill takes at `value`: 0 at `redAt` and under, 1 at `blackAt` and over, a straight line between. */
export function inkShare(value: number, redAt: number, blackAt: number): number {
  if (blackAt <= redAt) return 1;
  return Math.min(1, Math.max(0, (value - redAt) / (blackAt - redAt)));
}

/** The fill and thumb colour: the red token mixed into the ink token, so dark mode uses its own light ink. */
export function riskFill(share: number): string {
  return `color-mix(in srgb, var(--ink) ${Math.round(share * 1000) / 10}%, var(--danger))`;
}

/** What a screen reader hears for the slider value: the value and the end it is closer to. */
export function riskValueText(value: number, redAt: number, blackAt: number): string {
  const share = inkShare(value, redAt, blackAt);
  const end = share < 0.5 ? "closer to the higher liquidation risk end" : share > 0.5 ? "closer to the lower liquidation risk end" : "in the middle";
  return `${formatHundredths(value)}, ${end}`;
}
