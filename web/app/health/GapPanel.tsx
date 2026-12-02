import type { StockGap } from "@/lib/gapApi";

/** The worst overnight gap per stock since Sep 1. `gaps` is null when the server could not give them. */
export function GapPanel({ gaps, held }: { gaps: StockGap[] | null; held: string[] }) {
  const earliest = gaps && gaps.length > 0 ? gaps.map((g) => g.historyFrom).sort()[0] ?? "" : "";
  return (
    <section className="t-panel" aria-label="Worst overnight gap">
      <h2 className="t-gap-title">Worst overnight gap since Sep 1</h2>
      {gaps === null ? (
        <p role="status">The gap history is not available right now.</p>
      ) : (
        <div className="t-rows">
          {gaps.map((g) => {
            const isHeld = held.includes(g.symbol);
            return (
              <div className="t-row" key={g.symbol} data-testid="gap-row" data-held={isHeld ? "true" : undefined}>
                <strong className="t-sym">{g.symbol}</strong>
                <div className="t-cell">
                  <small>Gap</small>
                  <span data-testid="gap-percent">
                    {`${g.percent}% ${g.direction}`}
                  </span>
                </div>
                <div className="t-cell">
                  <small>Date</small>
                  <span data-testid="gap-date">{g.date}</span>
                </div>
                <div className="t-cell">
                  <small>Before, after</small>
                  {"$" + g.before + " to $" + g.after}
                  {g.historyFrom > earliest ? <small>{`history from ${g.historyFrom}`}</small> : null}
                  {isHeld ? <small> you hold this stock</small> : null}
                </div>
              </div>
            );
          })}
        </div>
      )}
      <p className="t-note">A weekend or holiday counts as one gap. Prices come from the Aave price feed.</p>
    </section>
  );
}
