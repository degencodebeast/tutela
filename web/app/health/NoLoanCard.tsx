import Link from "next/link";

/** The card for an address with no loan: the plain sentence and, when the guard is deployed, the one real next step. */
export function NoLoanCard({ guardDeployed }: { guardDeployed: boolean }) {
  return (
    <section className="t-panel t-msg" role="status">
      <p>This address has no loan on the Aave V4 stock market on Base.</p>
      {guardDeployed ? (
        <Link className="t-link-btn" href="/borrow">
          Borrow against your stock
        </Link>
      ) : null}
    </section>
  );
}
