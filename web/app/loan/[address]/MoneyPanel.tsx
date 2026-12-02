"use client";

import { useEffect, useState } from "react";
import { formatUnits } from "viem";
import { describeFailure, sendRepay, sendSupply, sendWithdraw, usdcBalance, type Wallet } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";
import { parseAllowance } from "@/lib/ruleInput";

export type MoneyTab = "repay" | "withdraw" | "supply";

type After = { now: string; after: string | null; allowed: boolean };

const USDC_DECIMALS = 6;

const TITLES: Record<MoneyTab, string> = { repay: "Repay", withdraw: "Withdraw", supply: "Supply" };

/** Health factor after one repay or withdraw, read through the page server. Null while there is nothing to ask. */
function useAfter(address: string, action: "repay" | "withdraw", reserve: number, units: bigint | null): After | "error" | null {
  const [state, setState] = useState<After | "error" | null>(null);
  useEffect(() => {
    if (units === null) {
      setState(null);
      return;
    }
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/after/${address}?action=${action}&reserve=${reserve}&amount=${units}`, { signal: controller.signal });
        if (!res.ok) return setState("error");
        const body = (await res.json()) as { now?: unknown; after?: unknown; allowed?: unknown };
        if (typeof body.now !== "string" || typeof body.allowed !== "boolean") return setState("error");
        setState({ now: body.now, after: typeof body.after === "string" ? body.after : null, allowed: body.allowed });
      } catch {
        if (!controller.signal.aborted) setState("error");
      }
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [address, action, reserve, units]);
  return state;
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
}: {
  view: GuardView;
  wallet: Wallet | null;
  walletReady: boolean;
  tab: MoneyTab;
  onTab: (t: MoneyTab) => void;
  onChanged: () => void;
}) {
  const stocks = view.holdings.length > 0 ? view.holdings : [];
  const [reserveId, setReserveId] = useState<number>(view.rule.active ? view.rule.stockReserveId : (stocks[0]?.reserveId ?? 0));
  const [amount, setAmount] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string } | null>(null);

  const stock = stocks.find((s) => s.reserveId === reserveId);
  const decimals = tab === "repay" ? USDC_DECIMALS : (stock?.decimals ?? 8);
  const units = parseAllowance(amount, decimals);
  const after = useAfter(view.address, tab === "repay" ? "repay" : "withdraw", tab === "repay" ? 7 : reserveId, tab === "supply" ? null : units);
  const symbol = tab === "repay" ? "USDC" : (stock?.symbol ?? "");
  const underLimit = tab === "withdraw" && after !== null && after !== "error" && !after.allowed;

  const ready = walletReady && wallet !== null && units !== null && !busy && !underLimit && (tab === "supply" || after !== "error");

  async function submit() {
    if (!wallet || units === null) return;
    setBusy(true);
    setMessage(null);
    try {
      if (tab === "repay") {
        const balance = await usdcBalance(wallet);
        if (balance < units) throw new Error(`Your wallet holds ${formatUnits(balance, USDC_DECIMALS)} USDC, less than this repay`);
        await sendRepay(wallet, units);
      } else if (tab === "withdraw") {
        await sendWithdraw(wallet, reserveId, units);
      } else if (stock) {
        await sendSupply(wallet, stock, units);
      }
      setMessage({ tone: "ok", text: `${TITLES[tab]} done: ${amount} ${symbol}.` });
      setAmount("");
      onChanged();
    } catch (err) {
      setMessage({ tone: "error", text: describeFailure(err).text });
    } finally {
      setBusy(false);
    }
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
            {!walletReady ? <p className="t-note">Connect your wallet on the right network to continue.</p> : null}
          </div>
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
                  {after === null ? "–" : after === "error" ? "?" : (after.after ?? "no debt")}
                </span>
              </span>
            </div>
            <span className="t-sub">
              {after === "error" ? "The health factor after could not be read. Try again." : "Liquidation at 1.00. Withdraw stops at 1.40."}
            </span>
          </div>
        ) : null}
      </div>
    </section>
  );
}
