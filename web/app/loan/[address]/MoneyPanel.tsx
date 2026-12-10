"use client";

import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import { describeFailure, sendRepay, sendSupply, sendWithdraw, SENT_FAILED_TEXT, usdcBalance, type SentTx, type Wallet } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";
import { scheduleAfterRead } from "@/lib/afterSchedule";
import { afterKey, confirmBeforeSend, gateAfter, type After, type AfterKey, type AfterRead } from "@/lib/afterGate";
import { parseAllowance } from "@/lib/ruleInput";
import { didNotMove, isRecord, NO_ANSWER, parseSentTx, type ReadAgain, UNLOCKED_ANYWAY_TEXT, UNLOCKED_TEXT, untilStopped } from "@/lib/sentTx";
import { UnknownResult } from "../../UnknownResult";
import { useKept } from "../../useKept";

export type MoneyTab = "repay" | "withdraw" | "supply";

const USDC_DECIMALS = 6;

/** A sent transaction of this form whose result is not known yet, when it was sent, and what to say when it went through. */
type MoneySent = { sent: SentTx; at: number; title: string; done: string; withdrawn: Withdrawn | null };

/** A withdrawal, and the stock supplied before it (units, as text): the one action here that harms when it runs twice. */
type Withdrawn = { reserveId: number; amount: string; before: string };

function parseWithdrawn(v: unknown): Withdrawn | null {
  if (!isRecord(v) || typeof v.reserveId !== "number") return null;
  const units = (x: unknown): x is string => typeof x === "string" && /^\d+$/.test(x);
  return units(v.amount) && units(v.before) ? { reserveId: v.reserveId, amount: v.amount, before: v.before } : null;
}

function parseMoneySent(v: unknown): MoneySent | null {
  if (!isRecord(v) || typeof v.at !== "number" || typeof v.title !== "string" || typeof v.done !== "string") return null;
  const sent = parseSentTx(v.sent);
  return sent && { sent, at: v.at, title: v.title, done: v.done, withdrawn: parseWithdrawn(v.withdrawn) };
}

/** The supply of one stock in a loan; 0 when it is not listed, null when the loan could not be read. */
function suppliedIn(v: GuardView | null, reserveId: number): bigint | null {
  return v && (v.holdings.find((h) => h.reserveId === reserveId)?.supplied ?? 0n);
}

const TITLES: Record<MoneyTab, string> = { repay: "Repay", withdraw: "Withdraw", supply: "Supply" };

/** One health-factor-after read through the page server. "error" for any failure. */
async function readAfter(address: string, action: "repay" | "withdraw", reserve: number, units: bigint, signal?: AbortSignal): Promise<After | "error"> {
  try {
    const res = await fetch(`/api/after/${address}?action=${action}&reserve=${reserve}&amount=${units}`, { signal });
    if (!res.ok) return "error";
    const body = (await res.json()) as { now?: unknown; after?: unknown; allowed?: unknown };
    if (typeof body.now !== "string" || typeof body.allowed !== "boolean") return "error";
    return { now: body.now, after: typeof body.after === "string" ? body.after : null, allowed: body.allowed };
  } catch {
    return "error";
  }
}

/** The read for the question asked now. It keeps the question with the answer, so an older answer never passes for a newer one. */
function useAfter(address: string, key: AfterKey | null, action: "repay" | "withdraw", reserve: number, units: bigint | null, busy: boolean): AfterRead | null {
  const [read, setRead] = useState<AfterRead | null>(null);
  useEffect(() => {
    if (key === null || units === null) return;
    const controller = new AbortController();
    // No read starts while a write is being sent: the send reads again by itself first.
    const cancel = scheduleAfterRead({
      busy,
      delayMs: 300,
      run: async () => {
        const result = await readAfter(address, action, reserve, units, controller.signal);
        if (!controller.signal.aborted) setRead({ key, result });
      },
    });
    return () => {
      cancel();
      controller.abort();
    };
  }, [address, key, action, reserve, units, busy]);
  return read;
}

/**
 * Repay, withdraw and supply, straight from the borrower's wallet to Aave. Repay and withdraw stay open for
 * everyone the site serves. A withdraw is blocked when the health factor after would be under the 1.4 page limit.
 */
export function MoneyPanel({
  view,
  wallet,
  walletReady,
  tab,
  onTab,
  onChanged,
  readNow,
}: {
  view: GuardView;
  wallet: Wallet | null;
  walletReady: boolean;
  tab: MoneyTab;
  onTab: (t: MoneyTab) => void;
  onChanged: () => void;
  /** Reads the loan again; null when that failed. */
  readNow: () => Promise<GuardView | null>;
}) {
  const stocks = view.holdings.length > 0 ? view.holdings : [];
  const [reserveId, setReserveId] = useState<number>(view.rule.active ? view.rule.stockReserveId : (stocks[0]?.reserveId ?? 0));
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  // Counts the sends: a send that the user stopped waiting for no longer speaks for this form.
  const attempt = useRef(0);
  const waiting = useRef<() => void>(() => {});

  // A sent transaction whose result is not known yet. Nothing more can be sent here until it is: a second send could run twice. It outlives this page.
  const [unknown, setUnknown] = useKept("money-sent", view, parseMoneySent);

  const stock = stocks.find((s) => s.reserveId === reserveId);
  const decimals = tab === "repay" ? USDC_DECIMALS : (stock?.decimals ?? 8);
  const units = parseAllowance(amount, decimals);
  const action = tab === "repay" ? "repay" : "withdraw";
  const reserve = tab === "repay" ? 7 : reserveId;
  const key = tab === "supply" || units === null ? null : afterKey(action, reserve, units);
  const read = useAfter(view.address, key, action, reserve, tab === "supply" ? null : units, busy);
  // Only a read for the amount in the box now counts; any other read is treated as not yet read.
  const shown = read !== null && read.key === key ? read.result : null;
  const gate = tab === "supply" ? ({ ok: true, reason: null } as const) : gateAfter(read, key);
  const symbol = tab === "repay" ? "USDC" : (stock?.symbol ?? "");
  const underLimit = tab === "withdraw" && shown !== null && shown !== "error" && !shown.allowed;

  const ready = walletReady && wallet !== null && units !== null && !busy && unknown === null && gate.ok;

  async function submit() {
    if (!wallet || units === null) return;
    const doneText = `${TITLES[tab]} done: ${amount} ${symbol}.`;
    const mine = ++attempt.current;
    const stopped = () => attempt.current !== mine;
    let withdrawn: Withdrawn | null = null;
    const keep = (sent: SentTx | null) => setUnknown(sent && { sent, at: Date.now(), title: TITLES[tab], done: doneText, withdrawn });
    waiting.current = () => setUnknown((now) => now ?? { sent: NO_ANSWER, at: Date.now(), title: TITLES[tab], done: doneText, withdrawn });
    const sender: Wallet = { ...wallet, provider: untilStopped(wallet.provider, stopped), onSent: keep };
    setBusy(true);
    setMessage(null);
    try {
      if (tab !== "supply") {
        // The last check: read the health factor after again for the amount being sent.
        const fresh = await confirmBeforeSend(() => readAfter(view.address, action, reserve, units));
        if (!fresh.ok) {
          setMessage({ tone: "error", text: fresh.reason ?? "Nothing was sent." });
          return;
        }
      }
      if (tab === "repay") {
        const balance = await usdcBalance(wallet);
        if (balance < units) throw new Error(`Your wallet holds ${formatUnits(balance, USDC_DECIMALS)} USDC, less than this repay`);
        await sendRepay(sender, units);
      } else if (tab === "withdraw") {
        const before = suppliedIn(await readNow(), reserveId);
        if (before !== null) withdrawn = { reserveId, amount: units.toString(), before: before.toString() };
        await sendWithdraw(sender, reserveId, units);
      } else if (stock) {
        await sendSupply(sender, stock, units);
      }
      setMessage({ tone: "ok", text: doneText });
      setAmount("");
      onChanged();
    } catch (err) {
      const f = describeFailure(err);
      if (f.kind === "unknown") {
        keep(f.sent);
        onChanged();
      } else {
        setUnknown((now) => (now?.sent.hash === null ? null : now));
        if (!stopped()) setMessage({ tone: "error", text: f.text });
      }
    } finally {
      if (!stopped()) setBusy(false);
    }
  }

  function onKnown(u: MoneySent, result: "success" | "failed") {
    setUnknown(null);
    if (result === "failed") return setMessage({ tone: "error", text: SENT_FAILED_TEXT });
    if (u.sent.step === "approval") return setMessage({ tone: "ok", text: `The approval went through. Press ${u.title} to go on.` });
    setMessage({ tone: "ok", text: u.done });
    onChanged();
  }

  /** The user does not wait for the wallet any longer. */
  function onStop() {
    attempt.current += 1;
    setBusy(false);
    waiting.current();
  }

  function onUnlock(checked: boolean) {
    setUnknown(null);
    setMessage({ tone: "ok", text: checked ? UNLOCKED_TEXT : UNLOCKED_ANYWAY_TEXT });
  }

  async function readAgain(u: MoneySent): Promise<ReadAgain> {
    const now = await readNow();
    if (now === null) return "failed";
    const w = u.withdrawn;
    const supplied = w && suppliedIn(now, w.reserveId);
    // A withdrawal takes the supply down, so both sides are turned round.
    return w && supplied !== null && didNotMove(-BigInt(w.before), -supplied, BigInt(w.amount)) ? "unchanged" : "read";
  }

  return (
    <section className="t-section" aria-label="Repay, withdraw and supply">
      <h2>Your loan</h2>
      <div className="t-tabs" role="tablist">
        {(Object.keys(TITLES) as MoneyTab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              onTab(t);
              setAmount("");
              setMessage(null);
            }}
          >
            {TITLES[t]}
          </button>
        ))}
      </div>
      <div className="t-money">
        <div className="t-fields">
          {tab !== "repay" ? (
            <div className="t-field">
              <span className="lbl" id="money-stock">
                Stock
              </span>
              <div className="t-radios" role="radiogroup" aria-labelledby="money-stock">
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
          ) : null}
          <div className="t-field">
            <label htmlFor="money-amount">{TITLES[tab]}</label>
            <div className="t-input">
              <input id="money-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <span>{symbol}</span>
            </div>
            {tab === "repay" ? (
              <button type="button" className="t-key plain" onClick={() => setAmount(formatUnits(view.debtUnits, USDC_DECIMALS))}>
                Repay the rest
              </button>
            ) : null}
            {tab === "withdraw" && stock ? (
              <button type="button" className="t-key plain" onClick={() => setAmount(formatUnits(stock.supplied, stock.decimals))}>
                All {stock.symbol} supplied
              </button>
            ) : null}
          </div>
          {underLimit ? (
            <p className="t-warn" role="status" data-testid="withdraw-blocked">
              <i aria-hidden="true" />
              This would take your health factor under 1.4. Withdraw less.
            </p>
          ) : null}
          <div>
            <button type="button" className="t-cta-btn" disabled={!ready} onClick={submit}>
              {busy ? "Working" : `${TITLES[tab]} ${tab === "repay" ? "" : "stock"}`.trim()}
            </button>
            {busy ? (
              <button type="button" className="t-key" onClick={onStop}>
                Stop waiting
              </button>
            ) : null}
            {!walletReady ? (
              <p className="t-note">Connect your wallet on the right network to continue.</p>
            ) : gate.reason && !underLimit ? (
              <p className="t-note" data-testid="money-reason">
                {gate.reason}
              </p>
            ) : null}
          </div>
          {unknown && !busy ? (
            <UnknownResult
              sent={unknown.sent}
              at={unknown.at}
              chainId={view.chainId}
              twice={unknown.title === TITLES.withdraw && unknown.sent.step === "main" ? "withdraw twice" : null}
              mode={view.mode}
              what={unknown.sent.step === "approval" ? `The approval for the ${unknown.title.toLowerCase()}` : `The ${unknown.title.toLowerCase()}`}
              onKnown={(result) => onKnown(unknown, result)}
              readAgain={() => readAgain(unknown)}
              onUnlock={onUnlock}
            />
          ) : null}
          {message ? (
            <p className="t-note" role={message.tone === "error" ? "alert" : "status"} data-testid="money-message">
              {message.text}
            </p>
          ) : null}
        </div>
        {tab !== "supply" ? (
          <div className="t-after" data-testid="health-after">
            <span className="label">Health factor after</span>
            <div className="pair">
              <span className="n">
                <small>now</small>
                <span className="now">{view.healthFactor ?? "none"}</span>
              </span>
              <span aria-label="to">→</span>
              <span className="n">
                <small>after</small>
                <span className="next" data-testid="health-after-value">
                  {shown === null ? "–" : shown === "error" ? "?" : (shown.after ?? "no debt")}
                </span>
              </span>
            </div>
            <span className="t-sub">
              {shown === "error" ? "The health factor after could not be read. Try again." : "Liquidation at 1.00. Withdraw stops at 1.40."}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
