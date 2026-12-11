import type { LoanTestProofView } from "@/lib/loanTestProof";
import "./loanProof.css";

/**
 * The loan test proof: our own test loan on Base, one row per step. A row says "not yet" until the data file holds its transaction.
 * It reads the view only; it sends nothing and calls no chain.
 */
export function LoanTestProof({ view }: { view: LoanTestProofView }) {
  return (
    <section className="tv-sec" aria-labelledby="vP">
      <h2 id="vP" className="tv-h2">
        A real rescue on Base
      </h2>
      <p className="tv-p">
        We tested Tutela with our own loan of 1.27 USDC. We borrowed a little more on Aave to set off the rescue, and Tutela repaid the loan about 3
        seconds later. Check every step on Basescan.
      </p>
      <dl className="tv-proof">
        {view.rows.map((r) => (
          <div key={r.id}>
            <dt>{r.step}</dt>
            <dd>
              <span>{r.shows}</span>
              <span className="tv-proof-tx">
                {r.link === null ? <span>Basescan: not yet</span> : <a href={r.link.href} aria-label={`${r.step}: see it on Basescan`}>See it on Basescan</a>}
              </span>
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
