import type { GuardLimits } from "./staticPages";
import { percent } from "./guardLimits";

/**
 * The words of the "How it works" and "Known limits" blocks and of the owner powers sentence: one place for the health
 * page, the loan page and the judge page. Each line follows a source (contracts/src/TutelaGuard.sol,
 * contracts/src/CollateralChecks.sol, the README "Limits and risks" and "Owner powers" sections, docs/guard-limits.json),
 * and lib/limits.test.ts reads those sources and checks it.
 */

export const HOW_IT_WORKS =
  "If your health factor falls below your trigger, the guard can step in. It sells some of your stock, repays part or all of your loan, and puts the unsold stock back. Anyone can start a rescue, and they earn the tip.";

/** The 60 second price window of the contract (TWAP_WINDOW). */
export const PRICE_WINDOW_SECONDS = 60;
/** The contract's feed age limit (CollateralChecks MAX_FEED_AGE). */
export const FEED_AGE_HOURS = 25;

/** The four limit lines. The band ceiling comes from docs/guard-limits.json through `limits`. */
export function knownLimits(limits: GuardLimits): string[] {
  const minutes = PRICE_WINDOW_SECONDS / 60;
  return [
    `The guard stops when stock prices are more than ${FEED_AGE_HOURS} hours old, as on most weekends. It starts again when trading reopens, on Sunday at 20:00 ET or after a Monday holiday.`,
    `After a sudden price fall, the guard waits about ${minutes === 1 ? "a minute" : `${minutes} minutes`} for prices to settle.`,
    `The guard can lose up to ${percent(limits.bandCeilingBps)}% of the stock's value in a sale if another trader gets in first.`,
    "We block some regions on this site. Anyone can still use the contracts on Base.",
  ];
}

/** What the owner can and cannot do: the three onlyOwner functions and the two step transfer of TutelaGuard, and the README's cannot list. */
export const OWNER_POWERS =
  "The owner can lower the largest sale per protect, lower the fee, set the minimum tip between 0.05 and 1.00 USDC, and hand over or give up ownership. The owner cannot raise a sale limit or the fee, change a pool or the fee recipient, move funds or upgrade the contract.";
