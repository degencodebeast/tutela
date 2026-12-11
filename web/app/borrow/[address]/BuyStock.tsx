import { CopyAddressButton } from "../../CopyAddressButton";
import { AERODROME_BUY_URL, buyOnAerodrome } from "@/lib/buyStock";

/**
 * "Need NVDAc? Buy it on Aerodrome", for the stock selected in the Deposit box. The link opens a new tab and is built from the stock's
 * token address (lib/buyStock.ts). While the link format is not set, the short token address and a Copy button show instead.
 */
export function BuyStock({ stock, urlTemplate = AERODROME_BUY_URL }: { stock: { symbol: string; underlying: string } | undefined; urlTemplate?: string | null }) {
  const option = buyOnAerodrome(stock, urlTemplate);
  if (stock === undefined || option === null) return null;
  return (
    <p className="t-note" data-testid="buy-stock">
      {`Need ${stock.symbol}? `}
      {option.kind === "link" ? (
        <a href={option.href} target="_blank" rel="noopener noreferrer">
          Buy it on Aerodrome
        </a>
      ) : (
        <>
          <span>{`Its token address is `}</span>
          <span className="mono" title={option.full}>
            {option.short}
          </span>{" "}
          <CopyAddressButton address={option.full} />
        </>
      )}
    </p>
  );
}
