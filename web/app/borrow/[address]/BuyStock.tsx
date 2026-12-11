import { CopyAddressButton } from "../../CopyAddressButton";
import { buyOnAero } from "@/lib/buyStock";

/**
 * "Need NVDAc? Buy it on Aero", for the stock selected in the Deposit box. The link opens a new tab and is built from the stock's token
 * address (lib/buyStock.ts). The short token address and a Copy button sit beside it, so a visitor can compare it with the token on Aero.
 */
export function BuyStock({ stock }: { stock: { symbol: string; underlying: string } | undefined }) {
  const option = buyOnAero(stock);
  if (stock === undefined || option === null) return null;
  return (
    <p className="t-note" data-testid="buy-stock">
      {`Need ${stock.symbol}? `}
      <a href={option.href} target="_blank" rel="noopener noreferrer">
        Buy it on Aero
      </a>{" "}
      <span className="mono" title={option.full}>
        {option.short}
      </span>{" "}
      <CopyAddressButton address={option.full} />
    </p>
  );
}
