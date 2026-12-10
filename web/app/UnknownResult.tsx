"use client";

import { useEffect, useRef, useState } from "react";
import { receiptResult, sentence, type SentTx } from "@/lib/flows";
import { basescanTxUrl } from "@/lib/receiptView";
import { checkAgain, watchSent } from "@/lib/sentTx";
import { providerOrNull } from "./WalletConnection";

/**
 * A sent transaction whose receipt could not be read (or that the wallet may have sent): it says that the result is not known, keeps the
 * transaction on the screen, and looks until it is known. The page sends nothing more meanwhile; "Check again" is the way out when the
 * transaction never runs. `what` names it ("The repay"), and `at` is when it was sent.
 */
export function UnknownResult({
  sent,
  at,
  mode,
  what,
  onKnown,
  readAgain,
  onUnlock,
}: {
  sent: SentTx;
  at: number;
  mode: string;
  what: string;
  onKnown: (result: "success" | "failed") => void;
  /** Reads the loan again. "known": the read showed the result, and the page shows it. */
  readAgain: () => Promise<"known" | "read" | "failed">;
  onUnlock: () => void;
}) {
  const now = useRef({ sent, onKnown, onUnlock });
  useEffect(() => {
    now.current = { sent, onKnown, onUnlock };
  });
  // False once this notice is off the screen: a check that ends later changes nothing.
  const here = useRef(true);
  const [checking, setChecking] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const look = () => receiptResult(providerOrNull(), now.current.sent);
  useEffect(() => {
    setWhy(null);
    if (sent.hash !== null) return watchSent(look, (result) => now.current.onKnown(result));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent.hash]);

  async function onCheck() {
    setChecking(true);
    setWhy(null);
    const answer = await checkAgain({ look, readAgain, at });
    if (!here.current) return;
    setChecking(false);
    if (answer.kind === "known") now.current.onKnown(answer.result);
    if (answer.kind === "unlock") now.current.onUnlock();
    if (answer.kind === "locked") setWhy(answer.why);
  }

  const link = sent.hash === null ? null : basescanTxUrl(mode, sent.hash);
  return (
    <div className="t-alert" role="status" data-testid="result-unknown" style={{ overflowWrap: "anywhere" }}>
      <p>
        {sent.hash === null
          ? `Your wallet gave an error: ${sentence(sent.reason)} ${what} may have been sent. Look in your wallet before you send it again. `
          : `${what} was sent. Its result is not known yet. This page keeps looking. Do not send it again before you know. `}
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer">
            See the transaction
          </a>
        ) : sent.hash !== null ? (
          <span className="mono">{sent.hash}</span>
        ) : null}
      </p>
      <p>If it never runs, for example because you cancelled it, check again to unlock this page.</p>
      {why ? <p data-testid="result-locked">{why}</p> : null}
      <div className="t-actions">
        <button type="button" className="t-key" disabled={checking} onClick={onCheck}>
          {checking ? "Checking" : "Check again"}
        </button>
      </div>
    </div>
  );
}
