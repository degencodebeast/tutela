import Link from "next/link";
import { PageFrame } from "./PageFrame";
import { Plate } from "./Plate";

/** The 404 page: the shared frame and a plate with one heading, one plain sentence and two links. Next sends it with status 404. The header shows a connected wallet only. */
export default function NotFound() {
  return (
    <PageFrame current={null} walletConnectedOnly>
      <main className="t-main">
        <Plate>
          <span className="t-big404">404</span>
          <h1 className="t-h1">This page doesn&apos;t exist.</h1>
          <p className="t-lead">The link may be old, or it may have a typo.</p>
          <div className="t-btns">
            <Link className="t-primary" href="/health">
              Go to Check a loan
            </Link>
            <Link className="t-second" href="/loan">
              Your loan
            </Link>
          </div>
        </Plate>
      </main>
    </PageFrame>
  );
}
