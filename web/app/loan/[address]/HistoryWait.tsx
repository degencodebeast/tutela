"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/** How often a loan with no debt reads again while its history is still loading. */
export const HISTORY_READ_AGAIN_MS = 2_000;
/** How long it keeps doing so: after this the "Check again" link of the loading note is the way, so an index that never catches up never loops. */
export const HISTORY_READ_AGAIN_FOR_MS = 60_000;

/**
 * A loan with no debt whose history is still loading (for example a liquidation a second ago that the server has not read yet) reads the
 * page again every 2 s, so the Liquidated panel shows by itself. It stops at once when the history is complete, and after 60 s in any case.
 */
export function HistoryWait({ reading }: { reading: boolean }) {
  const router = useRouter();
  // When this wait began. Each refresh draws the page again with `reading` still true: that never starts a new 60 s.
  const since = useRef<number | null>(null);
  useEffect(() => {
    if (!reading) {
      since.current = null;
      return;
    }
    since.current ??= Date.now();
    const began = since.current;
    if (Date.now() - began >= HISTORY_READ_AGAIN_FOR_MS) return;
    const again = setInterval(() => {
      if (Date.now() - began >= HISTORY_READ_AGAIN_FOR_MS) return clearInterval(again);
      router.refresh();
    }, HISTORY_READ_AGAIN_MS);
    return () => clearInterval(again);
  }, [reading, router]);
  return null;
}
