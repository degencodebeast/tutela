import { formatUnits } from "viem";

/**
 * What a Max button puts in a box: the whole balance as an exact decimal string (bigint units, never a float, never rounded), and the
 * screen-reader label. Nothing for a zero, unknown ("null") or failed ("error") balance: the button is off then.
 */
export function maxFill(balance: bigint | null | "error", decimals: number, symbol: string): { text: string; label: string } | null {
  if (balance === null || balance === "error" || balance <= 0n) return null;
  const text = formatUnits(balance, decimals);
  return { text, label: `Use all ${text} ${symbol}` };
}
