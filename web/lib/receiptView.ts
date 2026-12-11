import type { Receipt } from "./loanApi";
import { healthFactorText } from "./healthFactorText";

const USDC_DECIMALS = 6;
const PRICE_DECIMALS = 18;

/** Units as decimal text: at most `maxFraction` digits (cut, never rounded up), at least two, trailing zeros dropped past two. */
export function amountText(units: bigint, decimals: number, maxFraction: number): string {
  const base = 10n ** BigInt(decimals);
  const whole = units / base;
  const fraction = (units % base).toString().padStart(decimals, "0").slice(0, maxFraction).replace(/0+$/, "").padEnd(2, "0");
  return `${whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",")}.${fraction}`;
}

/** The Basescan page of a transaction. Only the real chain has one: a replay on a copy of Base has none. */
export function basescanTxUrl(mode: string, txHash: string): string | null {
  return mode === "mainnet" && /^0x[0-9a-fA-F]{64}$/.test(txHash) ? `https://basescan.org/tx/${txHash}` : null;
}

export type ReceiptRow = { label: string; value: string };

/** Every field of the receipt (spec 4.4) as a labelled row, in the event's order, plus the stock sent to the wallet when nothing was resupplied. */
export function receiptRows(r: Receipt): ReceiptRow[] {
  const stock = (units: bigint) => `${amountText(units, r.stockDecimals, 6)} ${r.stockSymbol}`;
  const usdc = (units: bigint) => `${amountText(units, USDC_DECIMALS, 6)} USDC`;
  const price = (units: bigint) => `${amountText(units, PRICE_DECIMALS, 4)} USDC per ${r.stockSymbol}`;
  return [
    { label: "Borrower", value: r.borrower },
    { label: "Stock", value: r.stockSymbol },
    { label: "Repaid", value: usdc(r.repay) },
    { label: "Stock taken from the loan", value: stock(r.stockWithdrawn) },
    { label: "Stock sold", value: stock(r.stockSold) },
    { label: "Stock put back", value: stock(r.stockResupplied) },
    // ADR 0005: when the Giver supply fails, the unsold rest goes to the borrower's wallet and nothing is resupplied. The
    // row shows only the slice's unsold rest (withdrawn - sold, never below 0): stock a stranger sent to the guard goes
    // with it, and the receipt does not count that.
    ...(r.stockResupplied === 0n && r.stockWithdrawn > r.stockSold
      ? [{ label: "Unsold stock sent to the borrower's wallet", value: stock(r.stockWithdrawn - r.stockSold) }]
      : []),
    { label: "USDC from the sale", value: usdc(r.usdcReceived) },
    { label: "Aave price", value: price(r.oraclePrice) },
    { label: "Average pool price", value: price(r.twapPrice) },
    { label: "Minimum sale price", value: price(r.floorPrice) },
    { label: "Fee", value: usdc(r.fee) },
    { label: "Tip", value: usdc(r.tip) },
    { label: "Health factor before", value: healthFactorText(r.healthFactorBefore) },
    { label: "Health factor after", value: healthFactorText(r.healthFactor) },
    { label: "Run by", value: r.caller },
  ];
}
