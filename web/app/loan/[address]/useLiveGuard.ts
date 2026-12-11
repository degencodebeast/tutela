"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { startGuardLive, type GuardLive, type GuardRead } from "@/lib/guardLive";
import { parseGuardCheck, parseGuardView, type GuardCheck, type GuardView } from "@/lib/guardView";

/** One read of the guard through the page server. Throws when the guard could not be read. */
export async function loadGuard(address: string): Promise<GuardView> {
  const res = await fetch(`/api/guard/${address}`, { cache: "no-store" });
  if (!res.ok) throw new Error(`the guard could not be read (status ${res.status})`);
  const view = parseGuardView(await res.json());
  if (view.address.toLowerCase() !== address.toLowerCase()) throw new Error("the answer is for another loan");
  return view;
}

/** One small check of the loan's position through the page server. Throws when it could not be read. */
export async function checkGuard(address: string): Promise<GuardCheck> {
  const res = await fetch(`/api/guard/${address}/check`, { cache: "no-store" });
  if (!res.ok) throw new Error(`the loan could not be checked (status ${res.status})`);
  return parseGuardCheck(await res.json());
}

/**
 * The guard's state of an open loan tab. The page comes with a read (`first`, read by the page server at `readAt`), but the browser may have
 * kept that page, so this reads the guard itself at once, and then about every minute while the tab is visible. A read changes only what
 * the page shows; it never reloads the page, so forms and wallet steps stay.
 */
export function useLiveGuard(first: GuardView, readAt?: number): { read: GuardRead; readSoon: () => void; readNow: () => Promise<GuardView | null> } {
  const [read, setRead] = useState<GuardRead>(() => ({ kind: "checking", view: first, startedAt: readAt ?? Date.now() }));
  const live = useRef<GuardLive | null>(null);
  useEffect(() => {
    const visible = () => document.visibilityState !== "hidden";
    const guard = startGuardLive({ read, visible: visible(), load: () => loadGuard(first.address), check: () => checkGuard(first.address), onRead: setRead });
    live.current = guard;
    // Any of these may be the first sign that the tab, the computer or the connection is back.
    const onSign = () => guard.setVisible(visible());
    document.addEventListener("visibilitychange", onSign);
    for (const sign of ["focus", "pageshow", "online"]) window.addEventListener(sign, onSign);
    return () => {
      document.removeEventListener("visibilitychange", onSign);
      for (const sign of ["focus", "pageshow", "online"]) window.removeEventListener(sign, onSign);
      guard.stop();
    };
    // The reader keeps its own state: it starts once for the loan of this page.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [first.address]);
  return {
    read,
    readSoon: useCallback(() => live.current?.readSoon(), []),
    readNow: useCallback(() => live.current?.readNow() ?? Promise.resolve(null), []),
  };
}
