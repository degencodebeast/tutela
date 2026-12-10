import { groupThousands } from "@/lib/health";
import { ageText, estimateText, FALLBACK_SOURCE, guardLine, heldWithoutEstimate, WEEKEND_LABELS, type WeekendStock } from "@/lib/weekend";
import type { WeekendResult } from "@/lib/weekendApi";

function missingText(symbols: string[]): string {
  const price = symbols.length === 1 ? "its Aave price" : "their Aave price";
  return `No weekend estimate for ${symbols.join(", ")}. The estimated health factor uses ${price}.`;
}

function WeekendRow({ stock }: { stock: WeekendStock }) {
  return (
    <div className="t-wk-row" data-testid="weekend-row">
      <div className="t-wk-sym">
        <strong className="t-sym">{stock.symbol}</strong>
        {stock.held ? <small className="t-tag">in your loan</small> : null}
      </div>
      <div className="t-cell">
        <small>Aave&apos;s paused price</small>
        {"$" + groupThousands(stock.aavePriceUsd)}
      </div>
      <div className="t-cell">
        <small>Weekend estimate</small>
        <span data-testid="weekend-estimate">{estimateText(stock)}</span>
        {stock.source === "chainlink" ? <small data-testid="weekend-source">{FALLBACK_SOURCE}</small> : null}
        {stock.ageSeconds !== null ? <small data-testid="weekend-age">{ageText(stock.ageSeconds)}</small> : null}
      </div>
    </div>
  );
}

/**
 * The weekend line for one loan, from the feed pause calendar on the server. While the feeds are live it says so
 * and shows no estimate. A failed read shows one plain line: the health page stays whole without it.
 */
export function WeekendPanel({ result }: { result: WeekendResult }) {
  if (result.kind === "error") {
    return (
      <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
        <p className="t-wk-line">{result.message}</p>
      </section>
    );
  }
  const view = result.view;
  switch (view.kind) {
    case "none":
      return null;
    case "live":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">Aave&apos;s stock prices are live.</p>
        </section>
      );
    case "noCalendar":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">The weekend line has no market calendar for this date.</p>
        </section>
      );
    case "paused":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">The US market is closed. Aave&apos;s stock prices are paused.</p>
          {view.guard !== null ? (
            <p className="t-wk-line" data-testid="weekend-guard">
              {guardLine(view.guard)}
            </p>
          ) : null}
          {view.guard !== null && view.guard.canAct ? (
            <p className="t-wk-line" data-testid="weekend-guard-needs">
              The guard also needs a rule that is on, a guard limit, and a stock that Aave has not paused.
            </p>
          ) : null}
          <div className="t-wk-labels">
            {WEEKEND_LABELS.map((label) => (
              <span className="t-wk-label" key={label}>
                {label}
              </span>
            ))}
          </div>
          {view.stocks.map((s) => (
            <WeekendRow key={s.symbol} stock={s} />
          ))}
          {heldWithoutEstimate(view.stocks).length > 0 ? (
            <p className="t-wk-note" data-testid="weekend-missing">
              {missingText(heldWithoutEstimate(view.stocks))}
            </p>
          ) : null}
          {view.healthFactorAtEstimate !== null ? (
            <div className="t-wk-hf">
              <span>Estimated health factor</span>
              <strong data-testid="weekend-health-factor">{view.healthFactorAtEstimate}</strong>
            </div>
          ) : null}
          <a className="t-link-btn" href="#margin-line" data-testid="weekend-margin-link">
            How far stocks can fall at Aave&apos;s price
          </a>
        </section>
      );
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}
