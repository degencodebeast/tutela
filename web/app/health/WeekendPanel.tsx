import { groupThousands } from "@/lib/health";
import { ageText, estimateText, FALLBACK_SOURCE, guardLine, heldWithoutEstimate, WEEKEND_LABELS, type WeekendStock } from "@/lib/weekend";
import type { WeekendResult } from "@/lib/weekendApi";

function missingText(symbols: string[]): string {
  return `There's no weekend estimate for ${symbols.join(", ")}, so we used Aave's price.`;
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
 * Shown in the weekend panel's place while its read runs, so the health result does not wait for it. It has the
 * one-line panel's box and one line of the same height: a live, no-calendar or failed answer replaces it without a jump.
 */
export function WeekendLoading() {
  return (
    <section className="t-weekend" aria-label="Weekend" role="status" aria-busy="true" data-testid="weekend-loading">
      <p className="t-wk-line">
        <span className="t-sr-only">Loading weekend prices</span>
        <span className="t-skel-bar" aria-hidden="true" style={{ display: "inline-block", verticalAlign: "middle", width: "min(320px, 70%)", height: "1em", borderRadius: 4 }} />
      </p>
    </section>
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
          <p className="t-wk-line">We don&apos;t have market hours for this date.</p>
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
              The guard must also be on, with enough limit left, and Aave must not have paused the stock.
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
