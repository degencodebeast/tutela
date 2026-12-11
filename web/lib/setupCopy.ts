import { estimateSentence, type EstimateState } from "./estimateText";
import { percent } from "./guardLimits";
import { formatHundredths } from "./ruleInput";
import type { GuardLimits } from "./staticPages";

/** The setup card's words, in one place: what the guard can do, how much it may sell, what it costs, and the wallet steps. */
export const CAN_DO_HEADING = "What the guard can do";
export const MAY_SELL_HEADING = "How much it may sell";
export const PAY_HEADING = "What you pay when it acts";
export const UPDATING_ESTIMATE = "Updating the estimate.";
export const NO_ESTIMATE = "We can't estimate this right now. The limit above still applies.";
export const TURN_ON_STEP = "Turn on the guard";

export function guardCanDo(o: { trigger: number; symbol: string; limit: string }): string {
  const most = o.limit === "" ? "the guard limit you set" : `${o.limit} ${o.symbol}`;
  return `If your health factor falls below ${formatHundredths(o.trigger)}, the guard can sell some of your ${o.symbol} and repay your loan. It can use up to ${most}.`;
}

export function guardAims(o: { target: number; repaysWholeLoan: boolean }): string {
  return o.repaysWholeLoan ? "This loan is small, so the guard repays all of it." : `It tries to bring your health factor back to about ${formatHundredths(o.target)}.`;
}

/** A decimal with its trailing zeros cut: 2.99540000 reads 2.9954. */
function trimmed(decimal: string): string {
  return decimal.includes(".") ? decimal.replace(/0+$/, "").replace(/\.$/, "") : decimal;
}

/** How much stock one step-in may sell. A server reason (no loan, below the smallest sale) is still said as it is. */
export function mayTakeSentence(estimate: EstimateState): string {
  switch (estimate.kind) {
    case "ok":
      return `About ${trimmed(estimate.stockSold)} ${estimate.symbol}, at today's prices. The real amount may differ.`;
    case "reading":
      return UPDATING_ESTIMATE;
    case "error":
      return NO_ESTIMATE;
    case "none":
      return estimateSentence(estimate, 0);
    default: {
      const _exhaustive: never = estimate;
      return _exhaustive;
    }
  }
}

export function payLines(limits: GuardLimits): string[] {
  return [
    `Tutela's fee: up to ${percent(limits.feeBps)}% of the amount repaid`,
    `Tip to whoever runs the rescue: up to ${percent(limits.tipMaxBps)}% of the amount repaid`,
    `The stock may sell for up to ${percent(limits.bandCeilingBps)}% below the market price`,
  ];
}

/** The wallet steps of setup, each with its network fee. */
export function signSteps(o: { limit: string; symbol: string }): string[] {
  const most = o.limit === "" ? `your guard limit of ${o.symbol}` : `${o.limit} ${o.symbol}`;
  return ["Let Aave's helper contracts act on your loan (no network fee)", `Let the guard use up to ${most} (no network fee)`, `${TURN_ON_STEP} (small network fee)`];
}

const TIMES = ["zero", "one", "two", "three"];
export function signStepsHeading(count: number): string {
  return `Your wallet will ask you ${TIMES[count] ?? String(count)} ${count === 1 ? "time" : "times"}`;
}
