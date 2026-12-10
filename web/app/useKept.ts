"use client";

import { useCallback, useEffect, useState } from "react";
import { listenKept, readKept, writeKept } from "@/lib/kept";

/**
 * A state of the page that outlives the page: the tab keeps it per loan and chain. A page that was left can still set it (its send ends
 * later), and the page on the screen hears of that. `parse` checks what was kept; null is nothing. It is null until the page runs in the browser.
 */
export function useKept<T extends object>(
  slot: string,
  loan: { chainId: number; address: string },
  parse: (raw: unknown) => T | null,
): [T | null, (next: T | null | ((now: T | null) => T | null)) => void] {
  const key = `tutela:${slot}:${loan.chainId}:${loan.address.toLowerCase()}`;
  const [value, setValue] = useState<T | null>(null);
  const read = (text: string | null): T | null => {
    try {
      return text === null ? null : parse(JSON.parse(text));
    } catch {
      return null;
    }
  };
  useEffect(() => {
    let shown: string | null = null;
    const show = () => {
      const text = readKept(key);
      if (text === shown) return;
      shown = text;
      setValue(read(text));
    };
    show();
    return listenKept(key, show);
    // `parse` is a plain function of the module.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  const set = useCallback(
    (next: T | null | ((now: T | null) => T | null)) => {
      const value = typeof next === "function" ? next(read(readKept(key))) : next;
      writeKept(key, value === null ? null : JSON.stringify(value));
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return [value, set];
}
