import { formatUnits } from "viem";

/**
 * The borrow screen's line about the stock in the wallet. `connected`: the site has a wallet. `canAct`: it is the loan's wallet, on
 * Base, so its balance is read. `balance`: null while it is read, "error" when the read failed.
 */
export function walletStockLine(o: { symbol: string; decimals: number; connected: boolean; canAct: boolean; balance: bigint | null | "error" }): string {
  if (!o.connected) return `Connect your wallet to see your ${o.symbol}.`;
  if (!o.canAct) return `Your ${o.symbol} balance shows when the wallet that owns this loan is connected on Base.`;
  if (o.balance === null) return `Loading your ${o.symbol} balance.`;
  if (o.balance === "error") return `We couldn't load your ${o.symbol} balance. Reload the page.`;
  return `In your wallet: ${formatUnits(o.balance, o.decimals)} ${o.symbol}.`;
}
