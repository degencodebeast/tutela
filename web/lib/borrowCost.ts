import { percent } from "./guardLimits";
import type { GuardLimits } from "./staticPages";

export type CostRow = { label: string; value: string; note: string | null };

/**
 * The cost box. The Aave rate is the live variable rate the server read from Aave (a percent with two decimals);
 * the fee and the tip come from the shared limits file, the same numbers as the Terms page.
 */
export function costRows({ aprPercent, limits }: { aprPercent: string; limits: GuardLimits }): CostRow[] {
  return [
    { label: "Aave borrow rate", value: `${aprPercent}% a year`, note: "Variable. It can change." },
    { label: "Tutela fee", value: `${percent(limits.feeBps)}% of the amount repaid`, note: null },
    { label: "Protect tip", value: `up to ${percent(limits.tipMaxBps)}% of the amount repaid`, note: null },
  ];
}
