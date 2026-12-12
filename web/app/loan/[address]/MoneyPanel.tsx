"use client";

import { useEffect, useRef, useState } from "react";
import { formatUnits } from "viem";
import { describeFailure, sendRepay, sendSupply, sendWithdraw, SENT_FAILED_TEXT, tokenBalance, usdcBalance, type Wallet } from "@/lib/flows";
import { maxFill } from "@/lib/maxFill";
import type { GuardView } from "@/lib/guardView";
import { scheduleAfterRead } from "@/lib/afterSchedule";
import { AFTER_ERROR_TEXT, afterKey, confirmBeforeSend, gateAfter, WITHDRAW_LIMIT_TEXT, type After, type AfterKey, type AfterRead } from "@/lib/afterGate";
import { parseAllowance } from "@/lib/ruleInput";
import { UNLOCKED_ANYWAY_TEXT, UNLOCKED_TEXT } from "@/lib/sentTx";
import { UnknownResult } from "../../UnknownResult";
import { TxLine } from "../../TxLine";
import { type MoneySent, moneyReadAgain, suppliedIn, useRepayLock, useWithdrawLock, type Withdrawn } from "../../moneyLock";
import { healthFactorText } from "@/lib/healthFactorText";

export type MoneyTab = "repay" | "withdraw" | "supply";

const USDC_DECIMALS = 6;

/** A transaction on the screen, and the lock that holds it. */
type Unknown = MoneySent & { lock: { unlock: () => void } };

const TITLES: Record<MoneyTab, string> = { repay: "Repay", withdraw: "Withdraw", supply: "Deposit" };
const DONE_VERBS: Record<MoneyTab, string> = { repay: "repaid", withdraw: "withdrew", supply: "deposited" };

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
  const stopSend = useRef<() => void>(() => {});
  // `tx`: the hash of the transaction a done message is about.
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string; tx?: string } | null>(null);

  // Each holds a sent transaction whose result is not known yet. An unknown withdrawal never stops a repay or a supply, which lower the risk.
  const withdrawLock = useWithdrawLock(view);
  const repayLock = useRepayLock(view);
  const lock = tab === "withdraw" ? withdrawLock : repayLock;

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

  // The wallet's balance for the Max button: USDC on Repay, the selected stock on Deposit. It is read for this wallet and token, and only that
  // answer counts. Withdraw needs no wallet balance (it is the supplied stock).
  const latestWallet = useRef(wallet);
  latestWallet.current = wallet;
  const balanceToken = tab === "repay" ? "usdc" : tab === "supply" ? (stock?.underlying ?? null) : null;
  // `sends` counts the sends that ended: the balance is read again after each, and until that read answers there is no balance to use (Max is off), never the old one.
  const [sends, setSends] = useState(0);
  const balanceKey = wallet && balanceToken !== null ? `${wallet.account}:${view.chainId}:${balanceToken}:${sends}` : null;
  const [walletBalance, setWalletBalance] = useState<{ key: string; value: bigint | "error" } | null>(null);
  useEffect(() => {
    const w = latestWallet.current;
    if (!w || balanceKey === null || balanceToken === null) return;
    let live = true;
    void (async () => {
      let value: bigint | "error";
      try {
        value = balanceToken === "usdc" ? await usdcBalance(w) : await tokenBalance(w, balanceToken as `0x${string}`);
      } catch {
        value = "error";
      }
      if (live) setWalletBalance({ key: balanceKey, value });
    })();
    return () => {
      live = false;
    };
  }, [balanceKey, balanceToken]);
  const known = balanceKey !== null && walletBalance !== null && walletBalance.key === balanceKey ? walletBalance.value : null;
  const underLimit = tab === "withdraw" && shown !== null && shown !== "error" && !shown.allowed;

  const unknowns: Unknown[] = [withdrawLock, repayLock].flatMap((l) => (l.unknown ? [{ ...l.unknown, lock: l }] : []));
  // The debt became 0 while the page was open: nothing is left to repay. The page moves to Withdraw and clears the amount, so a typed
  // repay amount never turns into a withdraw amount. It never moves while a send is open or its result is not known.
  const idle = !busy && unknowns.length === 0;
  useEffect(() => {
    if (view.debtUnits === 0n && tab === "repay" && idle) {
      setAmount("");
      onTab("withdraw");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view.debtUnits, tab, idle]);
  const ready = walletReady && wallet !== null && units !== null && !busy && lock.unknown === null && gate.ok;

  /** A send changed the wallet or the loan: read the wallet balance again, and tell the page. */
  function changed() {
    setSends((n) => n + 1);
    onChanged();
  }

  async function submit() {
    if (!wallet || units === null) return;
    const doneText = `You ${DONE_VERBS[tab]} ${amount} ${symbol}.`;
    let withdrawn: Withdrawn | null = null;
    let tx: string | undefined;
    const send = lock.begin(wallet, () => ({ title: TITLES[tab], done: doneText, withdrawn }));
    stopSend.current = lock.stop;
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
        if (balance < units) {
          setMessage({ tone: "error", text: `You only have ${formatUnits(balance, USDC_DECIMALS)} USDC in your wallet.` });
          return;
        }
        tx = await sendRepay(send.wallet, units);
      } else if (tab === "withdraw") {
        const before = suppliedIn(await readNow(), reserveId);
        if (before !== null) withdrawn = { reserveId, amount: units.toString(), before: before.toString() };
        tx = await sendWithdraw(send.wallet, reserveId, units);
      } else if (stock) {
        tx = await sendSupply(send.wallet, stock, units);
      }
      setMessage({ tone: "ok", text: doneText, tx });
      setAmount("");
      changed();
    } catch (err) {
      const f = describeFailure(err);
      if (f.kind === "unknown") {
        send.keep(f.sent);
        changed();
      } else {
        send.release();
        if (!send.stopped()) setMessage({ tone: "error", text: f.text });
      }
    } finally {
      if (!send.stopped()) setBusy(false);
    }
  }

  function onKnown(u: Unknown, result: "success" | "failed") {
    u.lock.unlock();
    if (result === "failed") return setMessage({ tone: "error", text: SENT_FAILED_TEXT });
    if (u.sent.step === "approval") return setMessage({ tone: "ok", text: `Permission granted. Press ${u.title} to continue.` });
    setMessage({ tone: "ok", text: u.done });
    changed();
  }

  /** The user does not wait for the wallet any longer. */
  function onStop() {
    setBusy(false);
    stopSend.current();
  }

  function onUnlock(u: Unknown, checked: boolean) {
    u.lock.unlock();
    setMessage({ tone: "ok", text: checked ? UNLOCKED_TEXT : UNLOCKED_ANYWAY_TEXT });
  }

  const amountLabel = tab === "repay" ? "Amount to repay" : tab === "withdraw" ? "Amount to withdraw" : "Amount to deposit";
  // Max: Repay is the lower of the debt and the wallet's USDC; Withdraw is all the stock supplied, and only with no debt (with a debt the most allowed
  // is not a figure the server gives, so there is no Max); Deposit is the wallet's whole balance of the selected stock. Exact units, never rounded up.
  const maxUnits: bigint | null | "error" =
    tab === "repay"
      ? known === null || known === "error" ? known : known < view.debtUnits ? known : view.debtUnits
      : tab === "withdraw"
        ? stock ? stock.supplied : null
        : known;
  const maxDecimals = tab === "repay" ? USDC_DECIMALS : (stock?.decimals ?? 8);
  const max = maxFill(maxUnits, maxDecimals, symbol);
  const showMax = tab !== "withdraw" || view.debtUnits === 0n;

  return (
    <section className="t-section" aria-label="Repay, withdraw and deposit">
      <h2>Your loan</h2>
      <div className="t-panel t-moneyplate">
      <span className="screw tl" aria-hidden="true" />
      <span className="screw tr" aria-hidden="true" />
      <span className="screw bl" aria-hidden="true" />
      <span className="screw br" aria-hidden="true" />
      <div className="t-tabs" role="tablist">
        {(Object.keys(TITLES) as MoneyTab[]).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            disabled={t === "repay" && view.debtUnits === 0n}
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
            <label htmlFor="money-amount">{amountLabel}</label>
            <div className="t-input">
              <input id="money-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} />
              <span>{symbol}</span>
              {showMax ? (
                <button
                  type="button"
                  className="t-max"
                  data-testid="money-max"
                  aria-label={max?.label ?? `Use all ${symbol}`}
                  disabled={max === null}
                  onClick={() => {
                    if (max !== null) setAmount(max.text);
                  }}
                >
                  Max
                </button>
              ) : null}
            </div>
          </div>
          {underLimit ? (
            <p className="t-warn" role="status" data-testid="withdraw-blocked">
              <i aria-hidden="true" />
              {WITHDRAW_LIMIT_TEXT}
            </p>
          ) : null}
          <div>
            <button type="button" className="t-cta-btn" disabled={!ready} onClick={submit}>
              {busy ? "Working..." : tab === "repay" ? (units === null ? "Repay" : `Repay ${formatUnits(units, USDC_DECIMALS)} USDC`) : `${TITLES[tab]} stock`}
            </button>
            {busy ? (
              <button type="button" className="t-key" onClick={onStop}>
                Stop waiting
              </button>
            ) : null}
            {!walletReady ? (
              <p className="t-note">Connect your wallet to Base to continue.</p>
            ) : gate.reason && !underLimit ? (
              <p className="t-note" data-testid="money-reason">
                {gate.reason}
              </p>
            ) : null}
          </div>
          {!busy
            ? unknowns.map((u) => (
                <UnknownResult
                  key={u.id}
                  sent={u.sent}
                  at={u.at}
                  chainId={view.chainId}
                  twice={u.title === TITLES.withdraw && u.sent.step === "main" ? "withdraw twice" : null}
                  mode={view.mode}
                  what={u.sent.step === "approval" ? `The permission for the ${u.title.toLowerCase()}` : `The ${u.title.toLowerCase()}`}
                  onKnown={(result) => onKnown(u, result)}
                  readAgain={async () => moneyReadAgain(u, await readNow())}
                  onUnlock={(checked) => onUnlock(u, checked)}
                />
              ))
            : null}
          {message ? (
            <p className="t-note" role={message.tone === "error" ? "alert" : "status"} data-testid="money-message">
              {message.text}
            </p>
          ) : null}
          {message?.tx ? <TxLine hash={message.tx} mode={view.mode} /> : null}
        </div>
        {tab !== "supply" ? (
          <div className="t-after" data-testid="health-after">
            <span className="label">New health factor</span>
            <div className="pair">
              <span className="n">
                <small>now</small>
                <span className="now">{healthFactorText(view.healthFactor)}</span>
              </span>
              <span aria-label="to">→</span>
              <span className="n">
                <span className="next" data-testid="health-after-value">
                  {shown === null ? "–" : shown === "error" ? "?" : healthFactorText(shown.after)}
                </span>
              </span>
            </div>
            <span className="t-sub">
              {shown === "error" ? AFTER_ERROR_TEXT : "Liquidation happens at 1.00. This site won't let you withdraw below 1.40."}
            </span>
          </div>
        ) : null}
      </div>
      </div>
    </section>
  );
}
