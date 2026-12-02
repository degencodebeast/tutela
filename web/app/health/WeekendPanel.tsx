import { groupThousands } from "@/lib/health";
import { estimateText, WEEKEND_LABELS, type WeekendStock } from "@/lib/weekend";
import type { WeekendResult } from "@/lib/weekendApi";

function WeekendRow({ stock }: { stock: WeekendStock }) {
  return (
    <div className="t-wk-row" data-testid="weekend-row">
      <strong className="t-sym">{stock.symbol}</strong>
      <div className="t-cell">
        <small>Aave&apos;s frozen price</small>
        {"$" + groupThousands(stock.aavePriceUsd)}
      </div>
      <div className="t-cell">
        <small>Weekend estimate</small>
        <span data-testid="weekend-estimate">{estimateText(stock)}</span>
      </div>
    </div>
  );
}

/**
 * The weekend line for one loan, from the market-hours clock on the server. While the US market is open it says so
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
    case "open":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">The US market is open. Aave prices are live.</p>
        </section>
      );
    case "noCalendar":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">The weekend line has no market calendar for this date.</p>
        </section>
      );
    case "closed":
      return (
        <section className="t-weekend" aria-label="Weekend" data-testid="weekend-panel">
          <p className="t-wk-line">The US market is closed. Aave&apos;s stock prices are frozen.</p>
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
          {view.healthFactorAtEstimate !== null ? (
            <div className="t-wk-hf">
              <span>Health factor at the estimate</span>
              <strong data-testid="weekend-health-factor">{view.healthFactorAtEstimate}</strong>
            </div>
          ) : null}
        </section>
      );
    default: {
      const _exhaustive: never = view;
      return _exhaustive;
    }
  }
}
