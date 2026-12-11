import Link from "next/link";
import { ShareRow } from "./ShareRow";
import { shortAddress } from "@/lib/shortAddress";
import type { ReactNode } from "react";
import { healthFactorText, NO_DEBT_WAD_FROM } from "@/lib/healthFactorText";
import {
  groupThousands,
  railPercent,
  RAIL_TARGET_PERCENT,
  RAIL_TRIGGER_PERCENT,
  statusOf,
  type Liquidation,
  type Status,
  type StockLine,
} from "@/lib/health";

const STATUS_WORD: Record<Status, string> = { under: "Below trigger", near: "Near trigger", healthy: "Healthy" };

function Rail({ wad, healthFactor }: { wad: bigint; healthFactor: string }) {
  const hf = `${railPercent(wad)}%`;
  const trig = `${RAIL_TRIGGER_PERCENT}%`;
  const targ = `${RAIL_TARGET_PERCENT}%`;
  return (
    <div
      className="t-rail"
      role="img"
      aria-label={`Rail from 1.00 to 1.60. Liquidation at 1.00. Trigger at 1.15, target at 1.25, health factor now ${healthFactorText(healthFactor)}.`}
    >
      <span className="lbl" style={{ left: targ, top: 0 }}>
        target 1.25
      </span>
      <span className="tmark" style={{ left: targ }} aria-hidden="true" />
      <div className="slot">
        <span className="hatch" style={{ width: trig }} />
      </div>
      <span className="trip" style={{ left: trig }} aria-hidden="true" />
      <span className="knob" style={{ left: hf }} aria-hidden="true" />
      <span className="end" style={{ left: 0 }}>
        1.00
      </span>
      <span className="lbl" style={{ left: trig, top: 58 }}>
        trigger 1.15
      </span>
      <span className="end" style={{ right: 0 }}>
        1.60
      </span>
    </div>
  );
}

function liquidationText(l: Liquidation): string {
  switch (l.kind) {
    case "price":
      return `$${groupThousands(l.priceUsd)} (−${l.dropPercent}%)`;
    case "reached":
      return `$${groupThousands(l.priceUsd)} (reached)`;
    case "none":
      return "no single-stock liquidation price";
    default: {
      const _exhaustive: never = l;
      return _exhaustive;
    }
  }
}

function StockRow({ stock }: { stock: StockLine }) {
  return (
    <div className="t-row" data-testid="stock-row">
      <strong className="t-sym">{stock.symbol}</strong>
      <div className="t-cell">
        <small>Amount, price, value</small>
        {stock.amount} at ${groupThousands(stock.priceUsd)} = ${groupThousands(stock.valueUsd)}
      </div>
      <div className="t-cell">
        <small>Liquidation price</small>
        <span data-testid="liquidation-price">{liquidationText(stock.liquidation)}</span>
      </div>
    </div>
  );
}

export type LoanHealth = {
  address: string;
  healthFactor: string;
  healthFactorWad: bigint;
  collateralUsd: string;
  debtUsdc: string;
  marginPercent: string;
  stocks: StockLine[];
};

/**
 * `dataLabel` is the visible label for fork data; it is null on mainnet. `weekend` is the weekend line panel, placed under the health panel. `guardDeployed` is false until a
 * guard exists: then no control that looks live is shown.
 */
export function HealthResult({
  loan,
  dataLabel,
  guardDeployed,
  weekend,
}: {
  loan: LoanHealth;
  dataLabel: string | null;
  guardDeployed: boolean;
  weekend?: ReactNode;
}) {
  const status = statusOf(loan.healthFactorWad);
  // No debt: "No debt" says it all, so no status plate and no trigger rail.
  const noDebt = loan.healthFactorWad >= NO_DEBT_WAD_FROM;
  return (
    <>
      <section className="t-panel" aria-label="Health">
        <span className="screw tl" aria-hidden="true" />
        <span className="screw tr" aria-hidden="true" />
        <span className="screw bl" aria-hidden="true" />
        <span className="screw br" aria-hidden="true" />
        <div className="t-well">
          <div className="top">
            <span className="label">Health factor</span>
            {dataLabel ? <span className="t-tag">{dataLabel}</span> : null}
          </div>
          <div className="t-hf-row">
            <span className="t-hf" data-testid="health-factor">
              {healthFactorText(loan.healthFactor)}
            </span>
            {noDebt ? null : (
              <span className={`t-status ${status}`} data-testid="status">
                <i aria-hidden="true" />
                {STATUS_WORD[status]}
              </span>
            )}
          </div>
          <span className="t-sub">
            Loan{" "}
            <span className="mono" title={loan.address}>
              {shortAddress(loan.address)}
            </span>
            . Liquidation at 1.00.
          </span>
        </div>
        {noDebt ? null : <Rail wad={loan.healthFactorWad} healthFactor={loan.healthFactor} />}
        {guardDeployed ? (
          <Link className="t-cta" href={`/loan/${loan.address}`}>
            Your loan? Set up a guard
          </Link>
        ) : null}
      </section>

      {weekend}

      <section className="t-lower">
        <div className="t-rows">
          {loan.stocks.map((s) => (
            <StockRow key={s.symbol} stock={s} />
          ))}
          {loan.stocks.length > 0 ? (
            <p className="t-margin" id="margin-line" data-testid="margin-line">
              If all the stock in this loan falls <strong>{`${loan.marginPercent}%`}</strong> together, it can be liquidated.
            </p>
          ) : null}
        </div>
        <div className="t-side">
          <div className="t-tiles">
            <div className="t-tile">
              <small>Collateral</small>
              <strong data-testid="collateral">${groupThousands(loan.collateralUsd)}</strong>
            </div>
            <div className="t-tile">
              <small>Debt</small>
              <strong data-testid="debt">{groupThousands(loan.debtUsdc)} USDC</strong>
            </div>
          </div>
          <ShareRow />
        </div>
      </section>
    </>
  );
}
