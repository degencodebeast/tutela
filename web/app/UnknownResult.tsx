"use client";

import { useEffect, useRef } from "react";
import { receiptResult, type SentTx } from "@/lib/flows";
import { basescanTxUrl } from "@/lib/receiptView";
import { watchSent } from "@/lib/sentTx";

/** A sent transaction whose receipt could not be read: it says that the result is not known, keeps the transaction on the screen, and looks until it is known. */
export function UnknownResult({ sent, mode, what, onKnown }: { sent: SentTx; mode: string; what: string; onKnown: (result: "success" | "failed") => void }) {
  const known = useRef(onKnown);
  useEffect(() => {
    known.current = onKnown;
  });
  useEffect(() => watchSent(() => receiptResult(sent), (result) => known.current(result)), [sent]);
  const link = basescanTxUrl(mode, sent.hash);
  return (
    <p className="t-alert" role="status" data-testid="result-unknown" style={{ overflowWrap: "anywhere" }}>
      {`${what} Its result is not known yet. This page keeps looking. Do not send it again before you know. `}
      {link ? <a href={link}>See the transaction</a> : <span className="mono">{sent.hash}</span>}
    </p>
  );
}
