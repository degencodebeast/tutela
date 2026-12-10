/**
 * The one real liquidation the start page, the Verify page, the README and the demo narration show.
 * Every figure is typed here once. The debt repaid, the stock taken and the time match the transaction on Base.
 * The guard cost and its worst case are replay estimates: a past replay, not a result and not a promise.
 * No account address is held or shown: the only link is the transaction.
 */
export const REAL_CASE = {
  date: "2026-11-20",
  time: "13:22 UTC",
  stock: "AAPLc",
  debtRepaid: "1,344.44",
  bonus: "66.54",
  bonusPercent: "4.95",
  guardCost: "4.29",
  guardCostWorst: "37.23",
  trigger: "1.15",
  txUrl: "https://basescan.org/tx/0xd021272e0dc66329c612ba8d0de7ef5ae77c60a8df0ce625302341d23a2a1058",
} as const;

const c = REAL_CASE;

/** The tag the pages put on every replay figure. */
export const REPLAY_ESTIMATE = "replay estimate";

/** The plain facts, one sentence each. The pages and the README read these lines. */
export function realCaseSentences(): string[] {
  return [
    `On ${c.date} at ${c.time}, a loan on the Aave stock market on Base was liquidated. It held ${c.stock}.`,
    `A liquidator repaid ${c.debtRepaid} USDC of its debt. The loan lost stock worth about ${c.bonus} USD more than that debt, a bonus of ${c.bonusPercent}%.`,
    `In our replay of past prices, the loan was already under a ${c.trigger} trigger at least one day before.`,
    `This loan did not use Tutela. Replay estimate: a Tutela guard would have cost about ${c.guardCost} USD, and at most ${c.guardCostWorst} USD in the worst case the minimum sale price allows. It is an estimate, not a promise.`,
  ];
}

/** Label and value pairs for a short list on a page. */
export function realCaseFields(): [string, string][] {
  return [
    ["When", `${c.date}, ${c.time}`],
    ["Stock", c.stock],
    ["Debt repaid", `${c.debtRepaid} USDC`],
    ["Stock above the debt", `about ${c.bonus} USD (${c.bonusPercent}%)`],
    ["Replay estimate: cost of a guard", `about ${c.guardCost} USD`],
    ["Replay estimate: worst case", `${c.guardCostWorst} USD`],
  ];
}

/** The one link: the transaction on Basescan. */
export function realCaseLink(): { label: string; href: string } {
  return { label: "See the liquidation on Basescan", href: c.txUrl };
}

/** The README paragraph. The README holds this exact text; web/lib/realCase.test.ts checks it. */
export function realCaseParagraph(): string {
  const { label, href } = realCaseLink();
  return `**A real case.** ${realCaseSentences().join(" ")} [${label}](${href}).`;
}
