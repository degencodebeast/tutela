"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { peekLoanOpened, takeLoanOpened } from "@/lib/loanOpened";
import { JUMP_LIMIT_MS, Opening } from "../../WalletJump";

const reducedMotion = () => typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/** Scrolls to the guard setup form and gives it the focus. */
function toSetup() {
  const target = typeof document === "undefined" ? null : document.getElementById("guard-setup");
  if (!target) return;
  target.scrollIntoView({ behavior: reducedMotion() ? "auto" : "smooth", block: "start" });
  target.focus({ preventScroll: true });
}

/**
 * "Your loan is open", once, on the loan page that a confirmed borrow in this tab opened. It reads only the tab's own mark (never the
 * URL) and uses it up. The page renders it only when its read shows debt.
 */
export function LoanOpenedCard({ address }: { address: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (takeLoanOpened(address)) setShown(true);
  }, [address]);
  if (!shown) return null;
  return (
    <section className="t-panel t-msg t-msg-stack" aria-label="Your loan is open" data-testid="loan-opened">
      <div role="status" aria-live="polite">
        <h2 style={{ fontSize: 20, margin: "0 0 8px" }}>Your loan is open</h2>
        <p style={{ margin: 0 }}>Turn on the guard so Tutela can step in before liquidation.</p>
      </div>
      <div className="t-msg-actions">
        <button type="button" className="t-cta-btn" onClick={toSetup}>
          Turn on the guard
        </button>
        <button type="button" className="t-link-btn" onClick={() => setShown(false)}>
          Skip for now
        </button>
      </div>
    </section>
  );
}

const noSubscribe = () => () => {};

/**
 * Right after a borrow in this tab, a read of the loan can come from a block before the borrow. Then the page says "Opening your loan"
 * and reads again until the debt shows, with a plain link after the limit; never "no stock loan yet". Without the mark: `children`.
 */
export function ArrivalWait({ address, children }: { address: string; children: ReactNode }) {
  const router = useRouter();
  const waiting = useSyncExternalStore(noSubscribe, () => peekLoanOpened(address), () => false);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!waiting) return;
    const again = setInterval(() => router.refresh(), 1_500);
    const limit = setTimeout(() => setLate(true), JUMP_LIMIT_MS);
    return () => {
      clearInterval(again);
      clearTimeout(limit);
    };
  }, [waiting, router]);
  if (!waiting) return <>{children}</>;
  return <Opening testId="loan-opening" text="Opening your loan" href={`/loan/${address}`} link="Open your loan" late={late} />;
}
