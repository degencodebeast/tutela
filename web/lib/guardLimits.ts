import type { GuardLimits } from "./staticPages";

/** 250 gives "2.5", 10 gives "0.1", 200 gives "2". */
export function percent(bps: number): string {
  return String(bps / 100);
}

/** The three caps a borrower agrees to, from docs/guard-limits.json: the same numbers as the Terms page. */
export function limitsSummary(limits: GuardLimits): string {
  return `The guard may sell up to ${percent(limits.bandCeilingBps)}% below the market price. Fees are at most ${percent(limits.feeBps)}% of the amount repaid, plus a tip of at most ${percent(limits.tipMaxBps)}% of the amount repaid to whoever runs protect.`;
}
