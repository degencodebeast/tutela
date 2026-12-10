import Link from "next/link";
import { PageFrame } from "./PageFrame";

/** The 404 page: the shared frame, one plain sentence and one link. Next sends it with status 404. */
export default function NotFound() {
  return (
    <PageFrame current={null}>
      <main className="t-main">
        <p>This page does not exist.</p>
        <p>
          <Link href="/health">Check a loan</Link>
        </p>
      </main>
    </PageFrame>
  );
}
