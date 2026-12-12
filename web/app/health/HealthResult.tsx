import Link from "next/link";
import { ShareRow } from "./ShareRow";
import { shortAddress } from "@/lib/shortAddress";
import type { ReactNode } from "react";
import { healthFactorFromWad, healthFactorText, NO_DEBT_WAD_FROM } from "@/lib/healthFactorText";
import {
  groupThousands,
  railPercent,
  statusOf,
  type Liquidation,
  type Status,
  type StockLine,
} from "@/lib/health";

const STATUS_WORD: Record<Status, string> = { under: "Below trigger", near: "Near trigger", healthy: "Healthy" };

/** The rail: the guard's own trigger and target when it is on; without a guard, no trigger and no target marks (never the defaults as if they were this loan's). */
function Rail({ wad, healthFactor, guard }: { wad: bigint; healthFactor: string; guard: GuardMarks | null }) {
  const hf = `${railPercent(wad)}%`;
  const marks = guard === null ? null : { trig: `${railPercent(guard.triggerWad)}%`, targ: `${railPercent(guard.targetWad)}%`, trigger: healthFactorFromWad(guard.triggerWad, 2), target: healthFactorFromWad(guard.targetWad, 2) };
  return (
    <div
      className="t-rail"
      role="img"
      aria-label={
        marks === null
          ? `Rail from 1.00 to 1.60. Liquidation at 1.00. Health factor now ${healthFactorText(healthFactor)}.`
          : `Rail from 1.00 to 1.60. Liquidation at 1.00. Trigger at ${marks.trigger}, target at ${marks.target}, health factor now ${healthFactorText(healthFactor)}.`
      }
    >
      {marks === null ? null : (
        <>
          <span className="lbl" style={{ left: marks.targ, top: 0 }}>
            target {marks.target}
          </span>
          <span className="tmark" style={{ left: marks.targ }} aria-hidden="true" />
        </>
      )}
      <div className="slot">{marks === null ? null : <span className="hatch" style={{ width: marks.trig }} />}</div>
      {marks === null ? null : <span className="trip" style={{ left: marks.trig }} aria-hidden="true" />}
      <span className="knob" style={{ left: hf }} aria-hidden="true" />
      <span className="end" style={{ left: 0 }}>
        1.00
      </span>
      {marks === null ? null : (
        <span className="lbl" style={{ left: marks.trig, top: 58 }}>
          trigger {marks.trigger}
        </span>
      )}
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
  /** The guard's own trigger and target when its rule is on; null or absent without one. */
  guard?: GuardMarks | null;
};

type GuardMarks = { triggerWad: bigint; targetWad: bigint };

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
  // The plate compares with the guard's own trigger and target; without a guard there is no trigger, so no plate.
  const status = loan.guard ? statusOf(loan.healthFactorWad, loan.guard) : null;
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
            {noDebt || status === null ? null : (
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
        {noDebt ? null : <Rail wad={loan.healthFactorWad} healthFactor={loan.healthFactor} guard={loan.guard ?? null} />}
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
