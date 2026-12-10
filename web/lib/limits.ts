import type { GuardLimits } from "./staticPages";
import { percent } from "./guardLimits";

/**
 * The words of the "How it works" and "Known limits" blocks and of the owner powers sentence: one place for the health
 * page, the loan page and the judge page. Each line follows a source (contracts/src/TutelaGuard.sol,
 * contracts/src/CollateralChecks.sol, the README "Stated limits" and "Owner powers" sections, docs/guard-limits.json),
 * and lib/limits.test.ts reads those sources and checks it.
 */

export const HOW_IT_WORKS =
  "When your health factor drops below your trigger, anyone can run protect. The guard repays part of your loan, sells just enough of your chosen stock above a minimum price, and returns the unsold stock to your loan. Every protect saves a receipt.";

/** The 60 second price window of the contract (TWAP_WINDOW). */
export const PRICE_WINDOW_SECONDS = 60;
/** The contract's feed age limit (CollateralChecks MAX_FEED_AGE). */
export const FEED_AGE_HOURS = 25;

/** The four limit lines. The band ceiling comes from docs/guard-limits.json through `limits`. */
export function knownLimits(limits: GuardLimits): string[] {
  const minutes = PRICE_WINDOW_SECONDS / 60;
  return [
    `On weekends the guard stops once the oldest price is ${FEED_AGE_HOURS} hours old. It starts again when the market reopens (Sunday 20:00 ET, or later after a Monday holiday).`,
    `After a sudden drop, protect waits for the average pool price to catch up, about ${minutes === 1 ? "one minute" : `${minutes} minutes`} after a single move.`,
    `A sale can lose up to ${percent(limits.bandCeilingBps)}% of the value of the stock sold if another trader jumps ahead of it.`,
    "The region block covers this site, not Base. Anyone can still use the contracts directly.",
  ];
}

/** What the owner can and cannot do: the three onlyOwner functions and the two step transfer of TutelaGuard, and the README's cannot list. */
export const OWNER_POWERS =
  "The owner can lower the largest sale per protect, lower the fee, set the minimum tip between 0.05 and 1.00 USDC, and hand over or give up ownership. The owner cannot raise a sale limit or the fee, change a pool or the fee recipient, move funds or upgrade the contract.";
