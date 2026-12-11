"use client";

import { useEffect, useRef, useState } from "react";
import { capitalSentence, receiptResult, type SentTx } from "@/lib/flows";
import { basescanTxUrl } from "@/lib/receiptView";
import { checkAgain, watchSent, type ReadAgain } from "@/lib/sentTx";
import { providerOrNull } from "./WalletConnection";

/**
 * A sent transaction whose receipt could not be read (or that the wallet may have sent): it says that the result is not known, keeps the
 * transaction on the screen, and looks until it is known. The page sends nothing more meanwhile; "Check again" is the way out when the
 * transaction never runs. Where a second run only lowers the loan's risk (a turn-off, a repay, a supply) the user may unlock it at once. `what` names it ("The repay"), and `at` is when it was sent.
 */
export function UnknownResult({
  sent,
  at,
  chainId,
  mode,
  what,
  twice,
  onKnown,
  readAgain,
  onUnlock,
}: {
  sent: SentTx;
  at: number;
  chainId: number;
  mode: string;
  what: string;
  /** The harm when it runs twice ("borrow twice"); null where a second run does no harm. */
  twice: string | null;
  onKnown: (result: "success" | "failed") => void;
  readAgain: () => Promise<ReadAgain>;
  /** `checked`: the transaction was looked for and not found. */
  onUnlock: (checked: boolean) => void;
}) {
  const now = useRef({ sent, onKnown, onUnlock });
  useEffect(() => {
    now.current = { sent, onKnown, onUnlock };
  });
  // False once this notice is off the screen: a check that ends later changes nothing.
  const here = useRef(true);
  const [checking, setChecking] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  // The user asked to send anyway: the risk is on the screen.
  const [risk, setRisk] = useState(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const look = () => receiptResult(providerOrNull(), now.current.sent, chainId);
  useEffect(() => {
    setWhy(null);
    if (sent.hash !== null) return watchSent(look, (result) => now.current.onKnown(result));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sent.hash]);

  async function onCheck() {
    setChecking(true);
    setWhy(null);
    setRisk(false);
    const answer = await checkAgain({ look, readAgain, at, hasHash: sent.hash !== null, harms: twice !== null });
    if (!here.current) return;
    setChecking(false);
    if (answer.kind === "known") now.current.onKnown(answer.result);
    if (answer.kind === "unlock") now.current.onUnlock(true);
    if (answer.kind === "locked") setWhy(answer.why);
  }

  const link = sent.hash === null ? null : basescanTxUrl(mode, sent.hash);
  return (
    <div className="t-alert" role="status" data-testid="result-unknown" style={{ overflowWrap: "anywhere" }}>
      <p>
        {sent.hash === null
          ? `Your wallet didn't confirm this. ${capitalSentence(sent.reason)} ${what} may still have been sent, so check your wallet before you try again. `
          : `${what} was sent, but we don't know the result yet. We'll keep checking. Don't send it again yet. `}
        {link ? (
          <a href={link} target="_blank" rel="noopener noreferrer">
            See the transaction
          </a>
        ) : sent.hash !== null ? (
          <span className="mono">{sent.hash}</span>
        ) : null}
      </p>
      <p>
        {twice === null
          ? "If you cancelled it, you can unlock this page. Be careful: if you send it again and the first one goes through too, both will count."
          : "If you cancelled it, check again to unlock this page."}
      </p>
      {why ? <p data-testid="result-locked">{why}</p> : null}
      {risk ? <p data-testid="result-risk" role="alert">{`If the first one goes through too, you'll ${twice}. Check your wallet first.`}</p> : null}
      <div className="t-actions">
        <button type="button" className="t-key" disabled={checking} onClick={onCheck}>
          {checking ? "Checking" : "Check again"}
        </button>
        {twice === null ? (
          <button type="button" className="t-key" onClick={() => onUnlock(false)}>
            Unlock now
          </button>
        ) : risk ? (
          <button type="button" className="t-key" onClick={() => onUnlock(false)}>
            Unlock anyway
          </button>
        ) : why ? (
          <button type="button" className="t-key" onClick={() => setRisk(true)}>
            Send anyway
          </button>
        ) : null}
      </div>
    </div>
  );
}
