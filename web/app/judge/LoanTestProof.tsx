import type { LoanTestProofView } from "@/lib/loanTestProof";
import "./loanProof.css";

/**
 * The loan test proof: the builder's own test loan, one row per step. A row says "not yet" until the data file holds its transaction.
 * It reads the view only; it sends nothing and calls no chain.
 */
export function LoanTestProof({ view }: { view: LoanTestProofView }) {
  return (
    <section className="tv-sec" aria-labelledby="vP">
      <h2 id="vP" className="tv-h2">
        Loan test proof
      </h2>
      <p className="tv-p">A test loan by the builder on Base. Each step links its transaction once it is recorded; until then it says not yet. Every row is labelled "builder test". These rows are the builder's own test, not users.</p>
      <dl className="tv-proof">
        {view.rows.map((r) => (
          <div key={r.id}>
            <dt>{r.step}</dt>
            <dd>
              <span>{r.shows}</span>
              <span className="tv-proof-tx">
                {r.link === null ? <span>Basescan: not yet</span> : <a href={r.link.href}>{r.link.hash}</a>}
                <span className="tv-tag">{view.label}</span>
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
