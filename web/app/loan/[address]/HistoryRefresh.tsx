"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/** While the server is still reading past activity, ask the page for a fresh read every few seconds, at most this many times. */
const REFRESH_MS = 3000;
const MAX_REFRESHES = 40;

export function HistoryRefresh({ active }: { active: boolean }) {
  return active ? <Poller /> : null;
}

function Poller() {
  const router = useRouter();
  useEffect(() => {
    let n = 0;
    const id = setInterval(() => {
      n += 1;
      if (n > MAX_REFRESHES) clearInterval(id);
      else router.refresh();
    }, REFRESH_MS);
    return () => clearInterval(id);
  }, [router]);
  return null;
}
