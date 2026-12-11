"use client";

import { useEffect, useRef, useState } from "react";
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

/** How long the estimate waits after the last change of a slider or field before it asks. */
export const ESTIMATE_PAUSE_MS = 400;

/**
 * The setup estimate for the trigger, target and allowance on screen. It asks only after the values rest for ESTIMATE_PAUSE_MS and never
 * while a slider is held (`holding`), so a drag sends one request at the end. A newer change cancels the older request, and an answer for
 * an older question never shows: until the answer for the values on screen arrives, the state is "reading", never an old figure. A
 * change of the loan (`loan`) asks again at the same values.
 */
export function useEstimate(
  address: string,
  reserveId: number,
  trigger: number,
  target: number,
  allowance: bigint | null,
  enabled: boolean,
  holding = false,
  loan = "",
): EstimateState {
  const [read, setRead] = useState<{ key: string; state: EstimateState } | null>(null);
  // `loan` names the loan the answer is for (its debt and stock): when the loan changes, the same values are a new question.
  const key = `${estimateKey(reserveId, trigger, target, allowance)}|${loan}`;
  // The question the last answer is for: a slider let go at the same values asks nothing again.
  const answered = useRef<string | null>(null);
  useEffect(() => {
    if (!enabled || allowance === null || holding || answered.current === key) return;
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      const state = await readEstimate(address, reserveId, trigger, target, allowance, controller.signal);
      if (controller.signal.aborted) return;
      answered.current = state.kind === "error" ? null : key;
      setRead({ key, state });
    }, ESTIMATE_PAUSE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [address, reserveId, trigger, target, allowance, key, enabled, holding]);
  // No valid allowance typed: nothing to ask. The limit line beside it says what is needed.
  if (enabled && allowance === null) return { kind: "none", reason: "enter a guard limit above 0 to see it" };
  return read !== null && read.key === key && !holding ? read.state : { kind: "reading" };
}

/**
 * The estimate for the guard that is on: its own stock, trigger and target, with no allowance sent so the allowance does not cap it.
 * It reads again only when those change, and an answer for an older question never shows.
 */
export function useActiveEstimate(address: string, reserveId: number, trigger: number, target: number, enabled: boolean, positionKey = ""): EstimateState {
  const [read, setRead] = useState<{ key: string; state: EstimateState } | null>(null);
  // A new position (a rescue, a repay) makes the last estimate old: it is read again, and nothing is shown from the old one meanwhile.
  const key = `${estimateKey(reserveId, trigger, target, null)}|${positionKey}`;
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
