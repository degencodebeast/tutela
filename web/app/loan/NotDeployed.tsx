import Link from "next/link";
import { SiteHeader } from "../SiteHeader";

/** Shown on every /loan route while no guard is deployed. Plain text and one link: no form, no wallet code. */
export function NotDeployed() {
  return (
    <div className="tutela">
      <SiteHeader />
      <main className="t-main">
        <section className="t-panel t-msg" role="status">
          <p>Not deployed yet</p>
          <p>Tutela cannot protect a loan yet. You can still check the health of any loan.</p>
          <Link className="t-link-btn" href="/health">
            Check a loan
          </Link>
        </section>
      </main>
    </div>
  );
}
