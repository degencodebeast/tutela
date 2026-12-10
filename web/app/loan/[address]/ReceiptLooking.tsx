"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { HistoryState } from "@/lib/loanApi";

/** An unknown receipt is looked for again every 3 s for 60 s (the server reads a new receipt within seconds) before the page says none was found. */
export const LOOK_EVERY_MS = 3000;
export const LOOK_TIMES = 20;

/** "None found" only when the server has read all past activity; else it is still reading. */
export function receiptLookText(refreshes: number, history: HistoryState): string {
  if (refreshes < LOOK_TIMES) return "Still looking for this receipt. It may show in a moment.";
  return history === "complete" ? "No receipt found with this transaction for this loan." : "Still reading past activity. This receipt may show later. Check again in a minute.";
}

/** The receipt page only. It refreshes itself while it looks; the loan page never does (a refresh there would reset the guard form). */
export function ReceiptLooking({ history }: { history: HistoryState }) {
  const router = useRouter();
  const [refreshes, setRefreshes] = useState(0);
  useEffect(() => {
    if (refreshes >= LOOK_TIMES) return;
    const id = setTimeout(() => {
      setRefreshes((n) => n + 1);
      router.refresh();
    }, LOOK_EVERY_MS);
    return () => clearTimeout(id);
  }, [refreshes, router]);
  return <p>{receiptLookText(refreshes, history)}</p>;
}
