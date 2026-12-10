import { amountText, basescanTxUrl } from "@/lib/receiptView";
import type { Liquidation } from "@/lib/loanApi";

const USDC_DECIMALS = 6;
const RAY = 10n ** 27n;

/** A liquidation of this loan: who took part of the stock and how much, with the transaction. */
export function LiquidatedPanel({ liquidation, mode, earlier = false }: { liquidation: Liquidation; mode: string; earlier?: boolean }) {
  // The call restored premium debt on top of `debtRepaid`; a server that does not send it leaves the figure a lower bound.
  const premium = liquidation.restoredPremiumRay ?? null;
  const repaid = premium === null ? liquidation.debtRepaid : liquidation.debtRepaid + (premium + RAY - 1n) / RAY;
  const link = basescanTxUrl(mode, liquidation.txHash);
  return (
    <section className="t-panel t-liq" role="status" aria-label="Liquidated" data-testid="liquidated" style={{ overflowWrap: "anywhere" }}>
      <h2>{earlier ? "Liquidated earlier" : "Liquidated"}</h2>
      <div className="t-liq-body">
      <p>
        A liquidator repaid <strong data-testid="liquidated-debt">{`${premium === null ? "at least " : ""}${amountText(repaid, USDC_DECIMALS, 6)} USDC`}</strong> of this loan and took{" "}
        <strong data-testid="liquidated-stock">
          {`${amountText(liquidation.collateralSeized, liquidation.stockDecimals, 6)} ${liquidation.stockSymbol}`}
        </strong>{" "}
        of its stock, {`at block ${liquidation.blockNumber}`}. Transaction <code data-testid="liquidated-tx">{liquidation.txHash}</code>.
      </p>
      {premium === null ? <p>This page was not given the premium debt that the call also repaid, so the figure may be too low.</p> : null}
      {earlier ? null : <p>This page cannot tell whether this is why the loan has no debt now.</p>}
      {link !== null ? (
        <a href={link} target="_blank" rel="noreferrer">
          View this transaction on Basescan
        </a>
      ) : null}
      </div>
    </section>
  );
}
