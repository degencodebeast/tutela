import mainnet from "../../config/deployments/mainnet.json";
import { guardCompare, type Outcome } from "./guardCompare";
import { percent } from "./guardLimits";
import { mainnetLinks } from "./judgeLinks";
import { FEED_AGE_HOURS, PRICE_WINDOW_SECONDS } from "./limits";
import type { GuardLimits } from "./staticPages";

export type VerifyView = {
  steps: string[];
  contract: { address: string; href: string };
  compare: { forkLabel: string; block: number; date: string; without: Outcome; with: Outcome };
  ownerCan: string[];
  ownerCannot: string[];
  limits: { label: string; text: string }[];
};

/** The longest pool wait after a jump on the replay (AMZNc, 109 s): the README measured numbers, now in docs/technical-checks.md, which a test compares. */
const LONGEST_POOL_WAIT_SECONDS = 109;
/** The longest single wait in that run (FORK_FACTS.md, TWAP window line: "longest single wait 105 s"). */
const LONGEST_SINGLE_WAIT_SECONDS = 105;

/** What the owner can do: the three onlyOwner functions of TutelaGuard and its two step hand over. */
const OWNER_CAN = [
  "Lower the most the guard may sell in one go. A limit of 0 turns that stock off.",
  "Lower the fee.",
  "Change the smallest tip, within fixed limits.",
  "Hand over or give up ownership.",
];

/** What the owner cannot do: the README's list (also OWNER_POWERS in limits.ts). */
const OWNER_CANNOT = [
  "Move your money or your stock.",
  "Raise the fee.",
  "Raise a sale limit.",
  "Change where stock is sold or who gets the fee.",
  "Change the contract’s code.",
];

/**
 * The short Verify page. The guard is the one in config/deployments/mainnet.json; the two health factors, the block and the date come
 * from the one recorded run; the sale limit comes from docs/guard-limits.json; the hours and the wait come from the contract constants in limits.ts.
 */
export function verifyView(limits: GuardLimits): VerifyView {
  const source = mainnetLinks({ guard: mainnet.guard }).source;
  if (source === null) throw new Error("config/deployments/mainnet.json holds no well-formed guard address");
  const cmp = guardCompare();
  const wait = PRICE_WINDOW_SECONDS === 60 ? "one minute" : `${PRICE_WINDOW_SECONDS / 60} minutes`;
  return {
    steps: [
      "Open the contract on Basescan. Its code is published there, so anyone can read it.",
      "Look at the same price fall with and without the guard, below.",
      "Step through our recorded test run.",
      "Read what the owner can and can’t do, and the known limits.",
    ],
    contract: { address: mainnet.guard, href: source.href },
    compare: { forkLabel: cmp.forkLabel, block: cmp.block, date: cmp.date, without: cmp.withoutGuard, with: cmp.withGuard },
    ownerCan: OWNER_CAN,
    ownerCannot: OWNER_CANNOT,
    limits: [
      {
        label: "Weekends",
        text: `The guard stops once the oldest stock price is ${FEED_AGE_HOURS} hours old. It starts again when trading reopens: Sunday 20:00 ET, or later after a Monday holiday.`,
      },
      {
        label: "Sudden drops",
        text: `After a sudden drop, the guard waits for prices to settle. After a single jump this takes about ${wait}; in past price falls, pools blocked protect for up to ${LONGEST_POOL_WAIT_SECONDS} seconds in total (the longest single wait was ${LONGEST_SINGLE_WAIT_SECONDS}).`,
      },
      {
        label: "Cost of selling",
        text: `A sale can lose up to ${percent(limits.bandCeilingBps)}% of the value of the stock sold if another trader jumps ahead of it.`,
      },
      { label: "Region block", text: "It covers this website only. Anyone can still use the contracts directly." },
    ],
  };
}

/** The technical checks document in the public repository. It exists only once the repository address is an https address. */
export function technicalChecksHref(githubUrl: string): string | null {
  return /^https:\/\/\S+$/.test(githubUrl) ? `${githubUrl.replace(/\/+$/, "")}/blob/main/docs/technical-checks.md` : null;
}
