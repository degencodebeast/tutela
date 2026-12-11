import Link from "next/link";
import { PageFrame } from "../PageFrame";
import type { NavPage } from "../SiteHeader";

/** Shown on every /loan route while no guard is deployed. Plain text and one link: no form, no wallet code. */
export function NotDeployed({ current = "loan" }: { current?: NavPage }) {
  return (
    <PageFrame current={current}>
      <main className="t-main">
        <section className="t-panel t-msg" role="status">
          <p>Tutela isn&apos;t live yet</p>
          <p>You can still check any loan.</p>
          <Link className="t-link-btn" href="/health">
            Check a loan
          </Link>
        </section>
      </main>
    </PageFrame>
  );
}
