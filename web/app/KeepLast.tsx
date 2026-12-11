"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";

/** The page says nothing for this long after a read fails, then a quiet line; after the longer time one plain warning. */
const QUIET_MS = 30_000;
const WARN_MS = 120_000;

/**
 * Keeps the last good page on the screen when the page is read again and that read fails, and stays quiet about it: nothing for the first 30
 * seconds, then "Updating. Last checked N seconds ago.", and after two minutes one plain warning. The forms and wallet steps in the kept page
 * stay open. `empty` is shown when the first read already failed.
 */
export function KeepLast({ failure, empty, children }: { failure: string | null; empty: ReactNode; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  const lastGoodAt = useRef(Date.now());
  const failedAt = useRef<number | null>(null);
  const [, tick] = useState(0);
  if (failure === null) {
    last.current = children;
    lastGoodAt.current = Date.now();
    failedAt.current = null;
  } else if (failedAt.current === null) {
    failedAt.current = Date.now(); // the first failed read: the quiet times count from here, not from the last good page
  }
  const keeping = failure !== null && last.current !== null;
  useEffect(() => {
    if (!keeping) return;
    const id = setInterval(() => tick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [keeping]);
  const age = Date.now() - (failedAt.current ?? Date.now());
  const sinceGood = Date.now() - lastGoodAt.current;
  return (
    <>
      {keeping && age >= WARN_MS ? (
        <section className="t-panel t-msg" role="alert">
          <p>We cannot check your loan right now. Try again in a minute.</p>
        </section>
      ) : keeping && age >= QUIET_MS ? (
        <p className="t-note" role="status" data-testid="updating-line">
          {`Updating. Last checked ${Math.floor(sinceGood / 1000)} seconds ago.`}
        </p>
      ) : null}
      {failure === null ? children : last.current}
      {failure !== null && !keeping ? empty : null}
    </>
  );
}
