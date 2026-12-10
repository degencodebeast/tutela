"use client";

import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { afterKey, confirmBeforeSend, gateAfter, parseAfterBody, type After, type AfterRead } from "@/lib/afterGate";
import { scheduleAfterRead } from "@/lib/afterSchedule";
import { describeFailure, sendWithdraw, type Wallet } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";
import { parseAllowance } from "@/lib/ruleInput";

const LIMIT = "This would take your health factor under 1.4. Withdraw less.";

async function readAfter(address: string, reserve: number, units: bigint, signal?: AbortSignal): Promise<After | "error"> {
  try {
    const res = await fetch(`/api/after/${address}?action=withdraw&reserve=${reserve}&amount=${units}`, { signal });
    return res.ok ? parseAfterBody(await res.json()) : "error";
  } catch {
    return "error";
  }
}

/** The Withdraw tab of the borrow screen: take supplied stock out of the loan, with the health factor after and the 1.4 page limit. */
export function WithdrawTab({ view, wallet, walletReady, onChanged }: { view: GuardView; wallet: Wallet | null; walletReady: boolean; onChanged: () => void }) {
  const stocks = view.holdings;
  const [reserveId, setReserveId] = useState<number>(stocks.find((s) => s.supplied > 0n)?.reserveId ?? stocks[0]?.reserveId ?? 0);
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [read, setRead] = useState<AfterRead | null>(null);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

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
  const ready = walletReady && wallet !== null && units !== null && !busy && gate.ok;

  async function submit() {
    if (!wallet || units === null) return;
    setBusy(true);
    setMessage(null);
    try {
      const fresh = await confirmBeforeSend(() => readAfter(view.address, reserveId, units), LIMIT);
      if (!fresh.ok) return setMessage({ tone: "error", text: fresh.reason ?? "Nothing was sent." });
      await sendWithdraw(wallet, reserveId, units);
      setMessage({ tone: "ok", text: `Withdraw done: ${amount} ${stock?.symbol ?? ""}.` });
      setAmount("");
      onChanged();
    } catch (err) {
      setMessage({ tone: "error", text: describeFailure(err).text });
    } finally {
      setBusy(false);
    }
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
        {underLimit ? (
          <p className="t-warn" role="status" data-testid="withdraw-blocked">
            <i aria-hidden="true" />
            {LIMIT}
          </p>
        ) : null}
        <div>
          <button type="button" className="t-cta-btn" disabled={!ready} onClick={submit}>
            {busy ? "Working" : "Withdraw stock"}
          </button>
          {!walletReady ? <p className="t-note">Connect your wallet on the right network to continue.</p> : gate.reason && !underLimit ? <p className="t-note">{gate.reason}</p> : null}
        </div>
        {message ? (
          <p className="t-note" role={message.tone === "error" ? "alert" : "status"} data-testid="withdraw-message">
            {message.text}
          </p>
        ) : null}
      </div>
      <div className="t-after" data-testid="withdraw-after">
        <span className="label">Health factor after</span>
        <div className="pair">
          <span className="n">
            <small>now</small>
            <span className="now">{view.healthFactor ?? "none"}</span>
          </span>
          <span aria-label="to">→</span>
          <span className="n">
            <small>after</small>
            <span className={shown === null || shown === "error" ? "next empty" : "next"}>{shown === null ? "–" : shown === "error" ? "?" : (shown.after ?? "no debt")}</span>
          </span>
        </div>
        <span className="t-sub">{shown === "error" ? "The health factor after could not be read. Try again." : "Liquidation at 1.00. This page stops at 1.40."}</span>
      </div>
    </div>
  );
}
