import { formatHundredths } from "./ruleInput";

/**
 * The plain sentence before setup. It states the bound the rule sets, a limit and not an estimate: the guard
 * sells at most the allowance. A quote-based estimate of the amount comes with a later ticket.
 */
export function ruleStatement(a: { trigger: number; target: number; allowance: string; symbol: string }): string {
  const most = a.allowance === "" ? `your guard limit of ${a.symbol}` : `${a.allowance} ${a.symbol}`;
  return `If your health factor drops to ${formatHundredths(a.trigger)}, the guard repays some or all of your loan, sells at most ${most}, and brings your health factor to about ${formatHundredths(a.target)}, or repays the whole loan if it is small.`;
}
