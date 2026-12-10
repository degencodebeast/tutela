"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { startGuardLive, type GuardLive, type GuardRead } from "@/lib/guardLive";
import { parseGuardView, type GuardView } from "@/lib/guardView";

/** One read of the guard through the page server. Throws when the guard could not be read. */
async function loadGuard(address: string): Promise<GuardView> {
  const res = await fetch(`/api/guard/${address}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`the guard could not be read (status ${res.status})`);
  const view = parseGuardView(await res.json());
  if (view.address.toLowerCase() !== address.toLowerCase()) throw new Error("the answer is for another loan");
  return view;
}

/**
 * The guard's state of an open loan tab: the read the page came with, then a new one about every minute while the tab is visible. A read
 * changes only what the page shows; it never reloads the page, so forms and wallet steps stay. `readAt` is when the page server read `first`.
 */
export function useLiveGuard(first: GuardView, readAt?: number): { read: GuardRead; readSoon: () => void } {
  const [read, setRead] = useState<GuardRead>(() => ({ kind: "now", view: first, startedAt: readAt ?? Date.now() }));
  const live = useRef<GuardLive | null>(null);
  useEffect(() => {
    const guard = startGuardLive({ read, visible: document.visibilityState !== "hidden", load: () => loadGuard(first.address), onRead: setRead });
    live.current = guard;
    const onVisibility = () => guard.setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      guard.stop();
    };
    // The reader keeps its own state: it starts once for the loan of this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first.address]);
  return { read, readSoon: useCallback(() => live.current?.readSoon(), []) };
}
