import type { GuardLimits } from "./staticPages";
import { percent } from "./guardLimits";

/**
 * The words of the "How it works" and "Known limits" blocks and of the owner powers sentence: one place for the health
 * page, the loan page and the judge page. Each line follows a source (contracts/src/TutelaGuard.sol,
 * contracts/src/CollateralChecks.sol, the README "Stated limits" and "Owner powers" sections, docs/guard-limits.json),
 * and lib/limits.test.ts reads those sources and checks it.
 */

export const HOW_IT_WORKS =
  "When your loan falls under your trigger, anyone can call protect. The guard repays debt on your loan, sells only enough of the stock you chose, above a price floor, and puts the rest back into your loan. Every protect writes a receipt.";

/** The 60 second price window of the contract (TWAP_WINDOW). */
export const PRICE_WINDOW_SECONDS = 60;
/** The contract's feed age limit (CollateralChecks MAX_FEED_AGE). */
export const FEED_AGE_HOURS = 25;

/** The four limit lines. The band ceiling comes from docs/guard-limits.json through `limits`. */
export function knownLimits(limits: GuardLimits): string[] {
  const minutes = PRICE_WINDOW_SECONDS / 60;
  return [
    `On weekends the guard stops once the oldest price is ${FEED_AGE_HOURS} hours old, and starts again at the market reopen (Sunday 20:00 ET, later after a Monday holiday).`,
    `After a sudden drop, protect waits until the price average catches up, about ${minutes === 1 ? "one minute" : `${minutes} minutes`} after a single jump.`,
    `A sale can lose up to the band ceiling, ${percent(limits.bandCeilingBps)}% of the slice sold, to a sandwich trade.`,
    "The region block covers this site, not the chain: the contracts stay open to anyone.",
  ];
}

/** What the owner can and cannot do: the three onlyOwner functions and the two step transfer of TutelaGuard, and the README's cannot list. */
export const OWNER_POWERS =
  "The owner can lower a slice cap, lower the fee, set the minimum tip between 0.05 and 1.00 USDC, and hand over or give up ownership. The owner cannot raise a cap or the fee, change a pool or the fee recipient, move funds or upgrade the contract.";
