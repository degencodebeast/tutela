import { amountText, basescanTxUrl } from "@/lib/receiptView";
import type { Liquidation } from "@/lib/loanApi";

const USDC_DECIMALS = 6;

/** A liquidation of this loan: who took part of the stock and how much, with the transaction. A fork carries its own tag. */
export function LiquidatedPanel({ liquidation, mode, earlier = false }: { liquidation: Liquidation; mode: string; earlier?: boolean }) {
  const link = basescanTxUrl(mode, liquidation.txHash);
  return (
    <section className="t-panel t-msg" role="status" aria-label="Liquidated" data-testid="liquidated" style={{ overflowWrap: "anywhere" }}>
      {mode === "fork" ? <small className="t-note">Replay on a copy of Base</small> : null}
      <h2>{earlier ? "Liquidated earlier" : "Liquidated"}</h2>
      <p>
        A liquidator repaid <strong data-testid="liquidated-debt">{`${amountText(liquidation.debtRepaid, USDC_DECIMALS, 6)} USDC`}</strong> of this loan and took{" "}
        <strong data-testid="liquidated-stock">
          {`${amountText(liquidation.collateralSeized, liquidation.stockDecimals, 6)} ${liquidation.stockSymbol}`}
        </strong>{" "}
        of its stock, {`at block ${liquidation.blockNumber}`}. Transaction <code data-testid="liquidated-tx">{liquidation.txHash}</code>.
      </p>
      {link !== null ? (
        <a href={link} target="_blank" rel="noreferrer">
          View this transaction on Basescan
        </a>
      ) : null}
    </section>
  );
}
