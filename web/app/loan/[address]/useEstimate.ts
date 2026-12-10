"use client";

import { useEffect, useState } from "react";
import { estimateKey, estimatePath, parseEstimateBody, type EstimateState } from "@/lib/estimateText";

/** One estimate read through the page server. "error" for any failure. */
export async function readEstimate(address: string, reserveId: number, trigger: number, target: number, allowance: bigint | null, signal: AbortSignal): Promise<EstimateState> {
  try {
    const res = await fetch(estimatePath(address, reserveId, trigger, target, allowance), { signal });
    if (!res.ok) return { kind: "error" };
    return parseEstimateBody(await res.json());
  } catch {
    return { kind: "error" };
  }
}

/**
 * The setup estimate for the trigger, target and allowance on screen. It reads again only when the stock, the trigger, the target or the
 * allowance change (after a short pause), never on a timer or a new block, and an answer for an older question never shows.
 */
export function useEstimate(address: string, reserveId: number, trigger: number, target: number, allowance: bigint | null, enabled: boolean): EstimateState {
  const [read, setRead] = useState<{ key: string; state: EstimateState } | null>(null);
  const key = estimateKey(reserveId, trigger, target, allowance);
  useEffect(() => {
    if (!enabled || allowance === null) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const state = await readEstimate(address, reserveId, trigger, target, allowance, controller.signal);
      if (!controller.signal.aborted) setRead({ key, state });
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [address, reserveId, trigger, target, allowance, key, enabled]);
  // No valid allowance typed: nothing to ask. The limit line beside it says what is needed.
  if (enabled && allowance === null) return { kind: "none", reason: "enter a guard limit above 0 to see it" };
  return read !== null && read.key === key ? read.state : { kind: "reading" };
}

/**
 * The estimate for the guard that is on: its own stock, trigger and target, with no allowance sent so the allowance does not cap it.
 * It reads again only when those change, and an answer for an older question never shows.
 */
export function useActiveEstimate(address: string, reserveId: number, trigger: number, target: number, enabled: boolean): EstimateState {
  const [read, setRead] = useState<{ key: string; state: EstimateState } | null>(null);
  const key = estimateKey(reserveId, trigger, target, null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    readEstimate(address, reserveId, trigger, target, null, controller.signal).then((state) => {
      if (!controller.signal.aborted) setRead({ key, state });
    });
    return () => controller.abort();
  }, [address, reserveId, trigger, target, key, enabled]);
  return read !== null && read.key === key ? read.state : { kind: "reading" };
}
