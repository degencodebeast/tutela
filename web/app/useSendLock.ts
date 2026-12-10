"use client";

import { useCallback, useRef } from "react";
import type { SentTx, Wallet } from "@/lib/flows";
import { isRecord, newSendId, NO_ANSWER, parseSentTx, untilStopped } from "@/lib/sentTx";
import { useKept } from "./useKept";

/** A sent transaction whose result is not known, when it was sent, and which send kept it. */
export type SendNote = { id: string; sent: SentTx; at: number };

/** One send. Give `wallet` to the flow. */
export type Send = {
  wallet: Wallet;
  /** The user no longer waits for it: it must not speak for the form. */
  stopped: () => boolean;
  /** Keeps the transaction: its result is not known. */
  keep: (sent: SentTx) => void;
  /** It did not run: this send's own lock ends. The lock of a newer send stays. */
  release: () => void;
};

/**
 * The lock of a form that sends: while the result of a transaction is not known, nothing more may be sent (a second one could run twice).
 * It outlives the page, and every form with the same `slot` and loan shares it. `T` is what the form needs to speak about the transaction;
 * `parse` (a plain function of a module) checks it. Show `unknown` in an UnknownResult.
 */
export function useSendLock<T extends object>(slot: string, loan: { chainId: number; address: string }, parse: (raw: Record<string, unknown>) => T | null) {
  const [unknown, setUnknown] = useKept<T & SendNote>(slot, loan, (raw) => {
    if (!isRecord(raw) || typeof raw.at !== "number") return null;
    const sent = parseSentTx(raw.sent);
    const about = parse(raw);
    return sent && about && { ...about, id: typeof raw.id === "string" ? raw.id : "", sent, at: raw.at };
  });
  const stopLast = useRef<() => void>(() => {});

  /** Starts one send. `about` is asked each time that the transaction is kept. */
  function begin(wallet: Wallet, about: () => T): Send {
    const id = newSendId();
    let stopped = false;
    const note = (sent: SentTx): T & SendNote => ({ ...about(), id, sent, at: Date.now() });
    const onSent = (sent: SentTx | null) => setUnknown((now) => (now !== null && now.id !== id ? now : sent && note(sent)));
    stopLast.current = () => {
      if (stopped) return;
      stopped = true;
      setUnknown((now) => now ?? note(NO_ANSWER));
    };
    return {
      wallet: { ...wallet, provider: untilStopped(wallet.provider, () => stopped), onSent },
      stopped: () => stopped,
      keep: onSent,
      release: () => onSent(null),
    };
  }

  /** The user does not wait for the wallet any longer: the transaction may be sent, or not. */
  const stop = useCallback(() => stopLast.current(), []);
  const unlock = useCallback(() => setUnknown(null), [setUnknown]);
  return { unknown, begin, stop, unlock };
}
