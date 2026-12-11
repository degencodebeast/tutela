"use client";

import Link from "next/link";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

/** How long the jump to the wallet's page may take before the page offers a plain link to it. */
export const JUMP_LIMIT_MS = 8_000;

/**
 * Goes to `path(account)` once per connection of an account, with a replace so Back does not return to the front door. Returns true once the jump took
 * longer than the limit: the page then shows a plain link, so a slow or failed jump never traps the user.
 */
export function useWalletJump(account: string | null, path: (account: string) => string): boolean {
  const router = useRouter();
  const went = useRef<string | null>(null);
  const [late, setLate] = useState(false);
  useEffect(() => {
    setLate(false);
    if (account === null) return;
    const limit = setTimeout(() => setLate(true), JUMP_LIMIT_MS);
    return () => clearTimeout(limit);
  }, [account]);
  useEffect(() => {
    // A disconnect forgets the jump: the same wallet connected again jumps again.
    if (account === null) {
      went.current = null;
      return;
    }
    if (went.current === account) return;
    went.current = account;
    router.replace(path(account));
    // `path` is a plain function of the caller.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, router]);
  return late;
}

/**
 * The neutral state while the page goes to the wallet's page, never a connect step. After the limit a link to that page: a plain link by
 * default, so a client jump that is stuck is escaped with a full page load; `client` makes it a client navigation, for the loan page after
 * a borrow, which must keep this tab's own waiting state.
 */
export function Opening({ testId, text, href, link, late, client = false }: { testId: string; text: string; href: string; link: string; late: boolean; client?: boolean }) {
  return (
    <section className="t-panel t-msg" data-testid={testId} aria-busy={!late}>
      <p role="status" style={{ margin: 0 }}>
        {text}
      </p>
      {late ? (
        <p style={{ margin: "8px 0 0" }}>
          This is taking longer than usual. {client ? <Link href={href}>{link}</Link> : <a href={href}>{link}</a>}
        </p>
      ) : null}
    </section>
  );
}
