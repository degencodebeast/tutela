import type { GapData } from "@/lib/gapApi";

/** The worst overnight gap per stock since Sep 1. `gaps` is null when the server could not give them. */
export function GapPanel({ data, held }: { data: GapData | null; held: string[] }) {
  const earliest = data && data.gaps.length > 0 ? data.gaps.map((g) => g.historyFrom).sort()[0] ?? "" : "";
  return (
    <section className="t-panel" aria-label="Biggest overnight price move">
      <h2 className="t-gap-title">Biggest overnight price move since Sep 1</h2>
      {data === null ? (
        <p role="status">The overnight move history is not available right now.</p>
      ) : (
        <div className="t-rows">
          {data.gaps.map((g) => {
            const isHeld = held.some((h) => h.replace(/c$/, "") === g.symbol);
            return (
              <div className="t-row" key={g.symbol} data-testid="gap-row" data-held={isHeld ? "true" : undefined}>
                <strong className="t-sym">{g.symbol}</strong>
                <div className="t-cell">
                  <small>Move</small>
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
      {data === null ? null : <p className="t-note">{`${data.window}. A weekend or holiday counts as one overnight move. Past moves do not limit future ones.`}</p>}
    </section>
  );
}
