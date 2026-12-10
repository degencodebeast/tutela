"use client";

import { useRef, type ReactNode } from "react";

/**
 * Keeps the last good page on the screen when the page is read again and that read fails: the failure is said above it, and the forms and
 * wallet steps in it stay open. `empty` is shown when the first read already failed.
 */
export function KeepLast({ failure, empty, children }: { failure: string | null; empty: ReactNode; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  if (failure === null) last.current = children;
  const keeping = failure !== null && last.current !== null;
  return (
    <>
      {keeping ? (
        <section className="t-panel t-msg" role="alert">
          <p>{failure}</p>
        </section>
      ) : null}
      {failure === null ? children : last.current}
      {failure !== null && !keeping ? empty : null}
    </>
  );
}
