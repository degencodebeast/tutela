import Link from "next/link";
import { NO_DEBT } from "@/lib/healthFactorText";

/**
 * The card for an address with no debt: the plain sentence and, when the guard is deployed, the one real next step. `noDebt`: the address has stock
 * on Aave and no debt, so the card says that, with the health factor "No debt", never "no stock loan".
 */
export function NoLoanCard({ guardDeployed, noDebt = false }: { guardDeployed: boolean; noDebt?: boolean }) {
  return (
    <section className="t-panel t-msg" role="status">
      {noDebt ? (
        <>
          <p>
            Health factor: <span data-testid="health-factor">{NO_DEBT}</span>
          </p>
          <p>This wallet has stock on Aave and no debt.</p>
        </>
      ) : (
        <p>This wallet has no stock loan on Aave yet.</p>
      )}
      {guardDeployed ? (
        <Link className="t-link-btn" href="/borrow">
          Borrow against your stock
        </Link>
      ) : null}
    </section>
  );
}
