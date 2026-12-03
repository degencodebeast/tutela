"use client";

import { useEffect, useState } from "react";
import { estimateWad, parseEstimateBody, type EstimateState } from "@/lib/estimateText";

/** One estimate read through the page server. "error" for any failure. */
async function readEstimate(address: string, reserveId: number, trigger: number, target: number, signal: AbortSignal): Promise<EstimateState> {
  try {
    const res = await fetch(`/api/estimate/${address}?reserve=${reserveId}&trigger=${estimateWad(trigger)}&target=${estimateWad(target)}`, { signal });
    if (!res.ok) return { kind: "error" };
    return parseEstimateBody(await res.json());
  } catch {
    return { kind: "error" };
  }
}

/**
 * The setup estimate for the trigger and target on screen. It reads again only when the stock, the trigger or the target
 * change (after a short pause), never on a timer or a new block, and an answer for an older question never shows.
 */
export function useEstimate(address: string, reserveId: number, trigger: number, target: number, enabled: boolean): EstimateState {
  const [read, setRead] = useState<{ key: string; state: EstimateState } | null>(null);
  const key = `${reserveId}:${trigger}:${target}`;
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const state = await readEstimate(address, reserveId, trigger, target, controller.signal);
      if (!controller.signal.aborted) setRead({ key, state });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [address, reserveId, trigger, target, key, enabled]);
  return read !== null && read.key === key ? read.state : { kind: "reading" };
}
