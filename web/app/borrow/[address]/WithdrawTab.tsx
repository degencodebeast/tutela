"use client";

import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import { AFTER_ERROR_TEXT, afterKey, confirmBeforeSend, gateAfter, parseAfterBody, WITHDRAW_LIMIT_TEXT, type After, type AfterRead } from "@/lib/afterGate";
import { scheduleAfterRead } from "@/lib/afterSchedule";
import { describeFailure, sendWithdraw, SENT_FAILED_TEXT, type Wallet } from "@/lib/flows";
import { UNLOCKED_ANYWAY_TEXT, UNLOCKED_TEXT } from "@/lib/sentTx";
import { moneyReadAgain, suppliedIn, type MoneySent, type useWithdrawLock, type Withdrawn } from "../../moneyLock";
import { UnknownResult } from "../../UnknownResult";
import { TxLine } from "../../TxLine";
import type { GuardView } from "@/lib/guardView";
import { parseAllowance } from "@/lib/ruleInput";
import { healthFactorText } from "@/lib/healthFactorText";
import { riskWarning } from "@/lib/riskWarning";
import { RiskCard } from "./RiskCard";

const LIMIT = WITHDRAW_LIMIT_TEXT;

async function readAfter(address: string, reserve: number, units: bigint, signal?: AbortSignal): Promise<After | "error"> {
  try {
    const res = await fetch(`/api/after/${address}?action=withdraw&reserve=${reserve}&amount=${units}`, { signal });
    return res.ok ? parseAfterBody(await res.json()) : "error";
  } catch {
    return "error";
  }
}

/**
 * The Withdraw tab of the borrow screen: take supplied stock out of the loan, with the health factor after and the 1.4 page limit.
 * The lock, the in-flight flag and `blocked` (a borrow of this loan in flight or unknown) belong to the parent, which a tab change
 * does not remove, so a send in flight or an unknown result is never lost and two sends can never overlap.
 */
export function WithdrawTab({
  view,
  wallet,
  walletReady,
  connected,
  onConnect,
  onChanged,
  readNow,
  lock,
  busy,
  setBusy,
  blocked,
}: {
  view: GuardView;
  wallet: Wallet | null;
  walletReady: boolean;
  connected: boolean;
  onConnect: () => void;
  onChanged: () => void;
  readNow: () => Promise<GuardView | null>;
  lock: ReturnType<typeof useWithdrawLock>;
  busy: boolean;
  setBusy: (b: boolean) => void;
  blocked: boolean;
}) {
  const stocks = view.holdings;
  const [reserveId, setReserveId] = useState<number>(stocks.find((s) => s.supplied > 0n)?.reserveId ?? stocks[0]?.reserveId ?? 0);
  const [amount, setAmount] = useState("");
  const [read, setRead] = useState<AfterRead | null>(null);
  // `tx`: the hash of the transaction a done message is about.
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string; tx?: string } | null>(null);
  const stopSend = useRef<() => void>(() => {});

  const stock = stocks.find((s) => s.reserveId === reserveId);
  const units = parseAllowance(amount, stock?.decimals ?? 8);
  const key = units === null ? null : afterKey("withdraw", reserveId, units);

  useEffect(() => {
    if (key === null || units === null) return;
    const controller = new AbortController();
    const cancel = scheduleAfterRead({
      busy,
      delayMs: 300,
      run: async () => {
        const result = await readAfter(view.address, reserveId, units, controller.signal);
        if (!controller.signal.aborted) setRead({ key, result });
      },
    });
    return () => {
      cancel();
      controller.abort();
    };
  }, [view.address, reserveId, key, units, busy]);

  const shown = read !== null && read.key === key ? read.result : null;
  const gate = gateAfter(read, key, LIMIT);
  const underLimit = shown !== null && shown !== "error" && !shown.allowed;
  // The warning above the button, from the after-check answer only: no other read.
  const riskNow = shown === null || shown === "error" ? null : riskWarning({ after: shown.after, action: "withdraw", stockSymbol: stock?.symbol ?? "the stock", stockIsOnlyCollateral: shown.stockIsOnlyCollateral === true && stock !== undefined, guardTrigger: view.rule?.active ? view.rule.trigger : null });
  const ready = walletReady && wallet !== null && units !== null && !busy && !blocked && lock.unknown === null && gate.ok;
  const unknown: (MoneySent & { id: string }) | null = lock.unknown;

  async function submit() {
    if (!wallet || units === null) return;
    const doneText = `You withdrew ${amount} ${stock?.symbol ?? ""}.`;
    let withdrawn: Withdrawn | null = null;
    const send = lock.begin(wallet, () => ({ title: "Withdraw", done: doneText, withdrawn }));
    stopSend.current = lock.stop;
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await confirmBeforeSend(() => readAfter(view.address, reserveId, units), LIMIT);
      if (!fresh.ok) {
        setMessage({ tone: "error", text: fresh.reason ?? "Nothing was sent." });
        return;
      }
      const before = suppliedIn(await readNow(), reserveId);
      if (before !== null) withdrawn = { reserveId, amount: units.toString(), before: before.toString() };
      const tx = await sendWithdraw(send.wallet, reserveId, units);
      setMessage({ tone: "ok", text: doneText, tx });
      setAmount("");
      onChanged();
    } catch (err) {
      const f = describeFailure(err);
      if (f.kind === "unknown") {
        send.keep(f.sent);
        onChanged();
      } else {
        send.release();
        if (!send.stopped()) setMessage({ tone: "error", text: f.text });
      }
    } finally {
      if (!send.stopped()) setBusy(false);
    }
  }

  function onKnown(result: "success" | "failed") {
    lock.unlock();
    if (result === "failed") return setMessage({ tone: "error", text: SENT_FAILED_TEXT });
    setMessage({ tone: "ok", text: unknown?.done ?? "Withdraw done." });
    onChanged();
  }

  return (
    <div className="t-money" data-testid="withdraw-tab">
      <div className="t-fields">
        <div className="t-field">
          <span className="lbl" id="withdraw-stock">
            Stock
          </span>
          <div className="t-radios" role="radiogroup" aria-labelledby="withdraw-stock">
            {stocks.map((s) => (
              <button
                key={s.reserveId}
                type="button"
                role="radio"
                aria-checked={s.reserveId === reserveId}
                onClick={() => {
                  setReserveId(s.reserveId);
                  setAmount("");
                }}
              >
                {s.symbol}
              </button>
            ))}
          </div>
        </div>
        <div className="t-field">
          <label htmlFor="withdraw-amount">Withdraw</label>
          <div className="t-input">
            <input id="withdraw-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
            <span>{stock?.symbol ?? ""}</span>
          </div>
          {stock ? (
            <button type="button" className="t-key plain" onClick={() => setAmount(formatUnits(stock.supplied, stock.decimals))}>
              All {stock.symbol} supplied
            </button>
          ) : null}
        </div>
        <RiskCard warning={riskNow} testIds={{ blocked: "withdraw-blocked", room: "withdraw-risk" }} />
        <div>
          {!connected ? (
            <button type="button" className="t-cta-btn" onClick={onConnect}>
              Connect wallet
            </button>
          ) : (
            <>
              <button type="button" className="t-cta-btn" disabled={!ready} onClick={submit}>
                {busy ? "Working..." : "Withdraw stock"}
              </button>
              {busy ? (
                <button type="button" className="t-key" onClick={() => { setBusy(false); stopSend.current(); }}>
                  Stop waiting
                </button>
              ) : null}
            </>
          )}
          {connected && !walletReady ? <p className="t-note">Connect your wallet to Base to continue.</p> : blocked ? <p className="t-note" data-testid="withdraw-other-open">Wait for your borrow to finish.</p> : gate.reason && !underLimit ? <p className="t-note">{gate.reason}</p> : null}
        </div>
        {unknown && !busy ? (
          <UnknownResult
            sent={unknown.sent}
            at={unknown.at}
            chainId={view.chainId}
            twice={unknown.sent.step === "main" ? "withdraw twice" : null}
            mode={view.mode}
            what="The withdraw"
            onKnown={onKnown}
            readAgain={async () => moneyReadAgain(unknown, await readNow())}
            onUnlock={(checked) => {
              lock.unlock();
              setMessage({ tone: "ok", text: checked ? UNLOCKED_TEXT : UNLOCKED_ANYWAY_TEXT });
            }}
          />
        ) : null}
        {message ? (
          <p className="t-note" role={message.tone === "error" ? "alert" : "status"} data-testid="withdraw-message">
            {message.text}
          </p>
        ) : null}
        {message?.tx ? <TxLine hash={message.tx} mode={view.mode} /> : null}
      </div>
      <div className="t-after" data-testid="withdraw-after">
        <span className="label">New health factor</span>
        <div className="pair">
          <span className="n">
            <small>now</small>
            <span className="now">{healthFactorText(view.healthFactor)}</span>
          </span>
          <span aria-label="to">→</span>
          <span className="n">
            <span className={shown === null || shown === "error" ? "next empty" : "next"}>{shown === null ? "–" : shown === "error" ? "?" : healthFactorText(shown.after)}</span>
          </span>
        </div>
        <span className="t-sub">{shown === "error" ? AFTER_ERROR_TEXT : "Liquidation happens at 1.00. This site won't let you withdraw below 1.40."}</span>
      </div>
    </div>
  );
}
