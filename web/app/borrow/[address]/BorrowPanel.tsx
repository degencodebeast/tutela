"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatUnits, type Hex } from "viem";
import { AFTER_ERROR_TEXT, BORROW_LIMIT_TEXT, confirmBeforeSend, gateAfter, type After, type AfterRead } from "@/lib/afterGate";
import { borrowKey, readBorrowAfter, type DepositLeg, type StockReserve } from "@/lib/borrowApi";
import type { CostRow } from "@/lib/borrowCost";
import { BORROW_CONSENT_TEXT, REQUIRE_CONSENT } from "@/lib/consent";
import { describeFailure, sendBorrow, sendDeposit, SENT_FAILED_TEXT, suppliedAssets, tokenBalance } from "@/lib/flows";
import type { GuardView } from "@/lib/guardView";
import { scheduleAfterRead } from "@/lib/afterSchedule";
import { parseAllowance } from "@/lib/ruleInput";
import Link from "next/link";
import { loadGuard } from "../../loan/[address]/useLiveGuard";
import { didNotMove, UNLOCKED_ANYWAY_TEXT, UNLOCKED_TEXT, type ReadAgain } from "@/lib/sentTx";
import { UnknownResult } from "../../UnknownResult";
import { TxLine } from "../../TxLine";
import { type SendNote, useSendLock } from "../../useSendLock";
import { useWithdrawLock } from "../../moneyLock";
import { BuyStock } from "./BuyStock";
import { cutDecimals } from "@/lib/cutDecimals";
import { maxFill } from "@/lib/maxFill";
import { WithdrawTab } from "./WithdrawTab";
import { walletStockLine } from "@/lib/walletStockLine";
import { useWalletConnection, WalletBar } from "../../WalletConnection";
import { healthFactorText } from "@/lib/healthFactorText";
import { markLoanOpened } from "@/lib/loanOpened";
import { riskWarning } from "@/lib/riskWarning";
import { RiskCard } from "./RiskCard";

const USDC_DECIMALS = 6;
const BORROW_LIMIT = BORROW_LIMIT_TEXT;

/** What a sent transaction of this form was for. `debtBefore`: USDC units, as text, when it was read. */
type BorrowAbout = { stage: "deposit" | "borrow"; amount: string; debtBefore: string | null };
type BorrowSent = BorrowAbout & SendNote;

function parseBorrow(v: Record<string, unknown>): BorrowAbout | null {
  if (typeof v.amount !== "string" || (v.stage !== "deposit" && v.stage !== "borrow")) return null;
  return { stage: v.stage, amount: v.amount, debtBefore: typeof v.debtBefore === "string" && /^\d+$/.test(v.debtBefore) ? v.debtBefore : null };
}

/** The read for the question asked now. It keeps the question with the answer, so an older answer never passes for a newer one. */
function useBorrowAfter(address: string, key: string | null, borrowUnits: bigint | null, deposit: DepositLeg | null, busy: boolean): AfterRead | null {
  const [read, setRead] = useState<AfterRead | null>(null);
  useEffect(() => {
    if (key === null || borrowUnits === null) return;
    const controller = new AbortController();
    // No read starts while a write is being sent: the send reads again by itself first.
    const cancel = scheduleAfterRead({
      busy,
      delayMs: 300,
      run: async () => {
        const result = await readBorrowAfter(address, borrowUnits, deposit, controller.signal);
        if (!controller.signal.aborted) setRead({ key, result });
      },
    });
    return () => {
      cancel();
      controller.abort();
    };
    // `deposit` is an object made each render; the key already names its two numbers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [address, key, borrowUnits, busy]);
  return read;
}

/**
 * Deposit stock and borrow USDC, with the 1.4 page limit and the cost box. A confirmed borrow goes on to the loan page, where the
 * guard is set up; this page holds no guard setup. Every write goes through lib/flows.ts, which appends the Builder Code
 * suffix (`suffix`, from the shared config) and checks the chain and the owner right before the wallet call.
 */
export function BorrowPanel({
  view,
  suffix,
  stocks,
  costRows,
  mode,
}: {
  view: GuardView;
  suffix: Hex;
  stocks: StockReserve[];
  costRows: CostRow[];
  /** The shared config's mode: the Aero link shows on mainnet pages only. */
  mode?: "fork" | "mainnet";
}) {
  const router = useRouter();
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const walletConn = useWalletConnection(view, suffix);
  const { wallet, walletReady } = walletConn;

  const [reserveId, setReserveId] = useState<number>(stocks.find((s) => s.symbol === "NVDAc")?.reserveId ?? stocks[0]?.reserveId ?? 0);
  const [depositText, setDepositText] = useState("");
  const [borrowText, setBorrowText] = useState("");
  const [consent, setConsent] = useState(false);
  const [busy, setBusy] = useState(false);
  const [depositDone, setDepositDone] = useState<{ reserveId: number; text: string } | null>(null);
  const [borrowed, setBorrowed] = useState(false);
  const depositAttempt = useRef<{ reserveId: number; units: bigint; before: bigint } | null>(null);
  // The wallet's stock balance and which wallet and stock it is for. Both are plain values, so a read that gives the same answer draws
  // nothing again (the wallet object is new on each draw).
  const [walletStock, setWalletStock] = useState<bigint | "error" | null>(null);
  const [walletStockKey, setWalletStockKey] = useState<string | null>(null);
  // `tx`: the hash of the transaction a done message is about.
  const [message, setMessage] = useState<{ tone: "ok" | "error"; text: string; tx?: string } | null>(null);
  const [tab, setTab] = useState<"borrow" | "withdraw">("borrow");

  // A sent transaction whose result is not known yet. Nothing more can be sent here until it is: a second send could run twice. It outlives this page.
  const lock = useSendLock("borrow-sent", view, parseBorrow);
  // The withdraw lock and flag live here, not in the tab: a tab change removes nothing, and a borrow and a withdraw never overlap.
  const withdrawLock = useWithdrawLock(view);
  const [withdrawBusy, setWithdrawBusy] = useState(false);
  const { unknown } = lock;

  const stock = stocks.find((s) => s.reserveId === reserveId);
  const stockDecimals = stock?.decimals ?? 8;
  const supplied = view.holdings.find((h) => h.reserveId === reserveId)?.supplied ?? 0n;

  // An empty deposit box means "no deposit": a borrower who already supplied stock only borrows.
  const depositUnits = depositText === "" ? 0n : parseAllowance(depositText, stockDecimals);
  const borrowUnits = parseAllowance(borrowText, USDC_DECIMALS);
  const depositLeg: DepositLeg | null = depositUnits !== null && depositUnits > 0n && !depositDone ? { reserveId, units: depositUnits } : null;
  // The loan on the chain as this page last read it: a deposit or a withdraw changes it, and the server's answer (Safe max too) with it, so it is part of each read's key.
  const onChain = `${view.holdings.map((h) => `${h.reserveId}:${h.supplied}`).join(",")}:${view.debtUnits}`;
  // Once the borrow is confirmed the question is closed: a new read would add the same borrow to the loan it created.
  const key = borrowed || borrowUnits === null || depositUnits === null ? null : `${borrowKey(borrowUnits, depositLeg)}@${onChain}`;
  const hasExistingDeposit = view.holdings.some((h) => h.supplied > 0n);
  const depositOnChain = depositDone !== null || (depositText === "" && hasExistingDeposit);
  const depositNow: string | null = borrowed ? null : depositLeg !== null ? `${depositLeg.reserveId}:${depositLeg.units}@${onChain}` : depositOnChain ? `chain@${onChain}` : null;
  const readKey = key ?? (depositNow !== null ? `${borrowKey(1n, depositLeg)}@${onChain}` : null);
  const read = useBorrowAfter(view.address, readKey, borrowUnits ?? 1n, depositLeg, busy);
  const gate = gateAfter(read, key, BORROW_LIMIT);
  const shown = read !== null && read.key === key ? read.result : null;
  const underLimit = !borrowed && shown !== null && shown !== "error" && !shown.allowed;
  // The warning above the button, from the after-check answer only: no other read.
  const riskNow = borrowed || shown === null || shown === "error" ? null : riskWarning({ after: shown.after, action: "borrow", stockSymbol: stock?.symbol ?? "the stock", stockIsOnlyCollateral: shown.stockIsOnlyCollateral === true && stock !== undefined, guardTrigger: view.rule.active ? view.rule.trigger : null });
  const consentOk = !REQUIRE_CONSENT || consent;
  // Safe max: the most USDC that keeps the health factor at the site's limit with a small margin. The server gives it with the borrow read (the same read as the 1.40
// check): there is ONE read per change, for the borrow typed or, with none typed, for one unit, so a deposit change costs one request. A deposit that went through
// is on the chain, so it counts without a deposit leg. Only an answer for the deposit now is shown (never an old one), and the figure does not depend on the borrow typed.
  const [safeMemo, setSafeMemo] = useState<{ deposit: string; max: bigint } | "failed" | null>(null);
  const [safeMemoFor, setSafeMemoFor] = useState<string | null>(null);
  useEffect(() => {
    if (depositNow === null || read === null || read.key !== readKey) return;
    if (read.result === "error" || read.result.maxBorrow === undefined) {
      setSafeMemo("failed");
    } else {
      setSafeMemo({ deposit: depositNow, max: read.result.maxBorrow });
    }
    setSafeMemoFor(depositNow);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read]);
  const safeShownFor = depositNow !== null && safeMemoFor === depositNow ? safeMemo : null;
  const safeMax = safeShownFor !== null && safeShownFor !== "failed" ? safeShownFor.max : null;
  const safeState: "none" | "loading" | "failed" | "ok" = depositNow === null ? "none" : safeShownFor === null ? "loading" : safeShownFor === "failed" ? "failed" : "ok";

  // The wallet object is new on each draw: the read keys on the account, the chain and the stock (plain values), so typing reads nothing.
  const latestWallet = useRef(wallet);
  latestWallet.current = wallet;
  const stockReadKey = wallet && stock ? `${wallet.account}:${view.chainId}:${stock.underlying}` : null;
  // The wallet's whole balance of the selected stock, exact, once it is read for this wallet and stock; null while unknown, at zero or after a failed read.
  const depositMax = maxFill(stockReadKey !== null && walletStockKey === stockReadKey ? walletStock : null, stockDecimals, stock?.symbol ?? "stock");
  const stockToken = stock?.underlying;
  const refreshWalletStock = useCallback(async () => {
    const w = latestWallet.current;
    if (!w || !stockToken || stockReadKey === null) return;
    // Until the new answer arrives there is no balance to show or use (Max is off), never the old one.
    setWalletStockKey(null);
    try {
      setWalletStock(await tokenBalance(w, stockToken));
    } catch {
      setWalletStock("error");
    }
    setWalletStockKey(stockReadKey);
  }, [stockReadKey, stockToken]);
  useEffect(() => {
    void refreshWalletStock();
  }, [refreshWalletStock]);

  // The wallet's balance of the selected stock, once read for this wallet and stock.
  const knownStock = stockReadKey !== null && walletStockKey === stockReadKey ? walletStock : null;
  // The line under the Deposit box. The balance is in the top right when known; this line says what is not known, and the existing deposit when there is one (never a deposit of 0).
  const helperText = depositDone
    ? "Deposit done."
    : [
        knownStock !== null && knownStock !== "error" ? "" : walletStockLine({ symbol: stock?.symbol ?? "stock", decimals: stockDecimals, connected: walletConn.conn !== null, canAct: wallet !== null, balance: knownStock === "error" ? "error" : null }),
        supplied > 0n ? `Already deposited: ${formatUnits(supplied, stockDecimals)}. Leave this empty to borrow against it.` : "",
      ]
        .filter((t) => t !== "")
        .join(" ");
  // The disabled button names the next thing that is missing, in order: a deposit (unless the loan has one), a borrow amount, the tick.
  const hasDeposit = depositDone !== null || view.holdings.some((h) => h.supplied > 0n) || (depositUnits !== null && depositUnits > 0n);
  const nextMissing = borrowed ? null : !hasDeposit ? "Enter an amount to deposit" : borrowUnits === null ? "Enter an amount to borrow" : !consentOk ? "Tick the box above" : null;

  const ready = walletReady && wallet !== null && consentOk && gate.ok && !busy && unknown === null && !borrowed && !withdrawBusy && withdrawLock.unknown === null;

  /** Only after a confirmed receipt of the borrow. */
  function borrowDone(amount: string, tx?: string) {
    setBorrowed(true);
    depositAttempt.current = null;
    setMessage({ tone: "ok", text: `Borrowed ${amount} USDC.`, tx });
    // The loan page says "Your loan is open" once, from this tab's own mark (never from the URL), only when this borrow opened the
    // loan: a borrow on a loan that already had debt opens nothing. A push, so Back returns here.
    if (!(view.debtUnits > 0n)) markLoanOpened(view.address);
    router.push(`/loan/${view.address}`);
  }

  function onKnown(u: BorrowSent, result: "success" | "failed") {
    lock.unlock();
    if (result === "failed") return setMessage({ tone: "error", text: SENT_FAILED_TEXT });
    if (u.stage === "borrow") return borrowDone(u.amount);
    setMessage({ tone: "ok", text: "That step went through. Press the button again to continue." });
    void refreshWalletStock(); // a deposit whose result was found late took stock out of the wallet
  }

  async function readAgain(u: BorrowSent): Promise<ReadAgain> {
    const now = await loadGuard(view.address).catch(() => null);
    if (now === null) return "failed";
    router.refresh();
    const units = parseAllowance(u.amount, USDC_DECIMALS);
    return units !== null && u.debtBefore !== null && didNotMove(BigInt(u.debtBefore), now.debtUnits, units) ? "unchanged" : "read";
  }

  /** The user does not wait for the wallet any longer. */
  function onStop() {
    setBusy(false);
    lock.stop();
  }

  function onUnlock(checked: boolean) {
    lock.unlock();
    setMessage({ tone: "ok", text: checked ? UNLOCKED_TEXT : UNLOCKED_ANYWAY_TEXT });
  }

  async function submit() {
    if (!wallet || borrowUnits === null || depositUnits === null || !stock) return;
    setBusy(true);
    setMessage(null);
    let supplyDone = depositDone !== null;
    let stage: "deposit" | "borrow" = "deposit";
    let debtBefore: string | null = null;
    const send = lock.begin(wallet, () => ({ stage, amount: borrowText, debtBefore }));
    try {
      if (depositLeg) {
        // What was supplied before this deposit started is kept across retries, so a retry finds what is already done.
        let attempt = depositAttempt.current;
        if (!attempt || attempt.reserveId !== depositLeg.reserveId || attempt.units !== depositLeg.units) {
          attempt = { reserveId: depositLeg.reserveId, units: depositLeg.units, before: await suppliedAssets(wallet, depositLeg.reserveId) };
          depositAttempt.current = attempt;
        }
        supplyDone = (await suppliedAssets(wallet, attempt.reserveId)) >= attempt.before + attempt.units;
        if (!supplyDone) {
          // Nothing is sent yet: read the health factor after again for the deposit and the borrow together.
          const fresh = await confirmBeforeSend(() => readBorrowAfter(view.address, borrowUnits, depositLeg), BORROW_LIMIT);
          if (!fresh.ok) {
            setMessage({ tone: "error", text: fresh.reason ?? "Nothing was sent." });
            return;
          }
          const balance = await tokenBalance(wallet, stock.underlying);
          if (balance < depositLeg.units) {
            setMessage({ tone: "error", text: `You only have ${formatUnits(balance, stock.decimals)} ${stock.symbol} in your wallet.` });
            return;
          }
        }
        // Each missing step only: the supply, then the collateral switch. A step already done is skipped.
        await sendDeposit(send.wallet, stock, depositLeg.units, attempt.before);
        supplyDone = true;
        setDepositDone({ reserveId, text: depositText });
        // The deposit changed the wallet's stock: read it again.
        void refreshWalletStock();
      }
      debtBefore = await loadGuard(view.address).then((v) => v.debtUnits.toString(), () => null);
      // The deposit is on the chain now, so the question for the borrow has no deposit leg: read it again, then send.
      const last = await confirmBeforeSend(() => readBorrowAfter(view.address, borrowUnits, null), BORROW_LIMIT);
      if (!last.ok) {
        setMessage({ tone: "error", text: `${last.reason ?? "Nothing was sent."}${supplyDone ? " Your deposit went through." : ""}` });
        return;
      }
      stage = "borrow";
      // It waits for a successful receipt.
      borrowDone(borrowText, await sendBorrow(send.wallet, borrowUnits));
    } catch (err) {
      const f = describeFailure(err);
      if (f.kind === "unknown") return send.keep(f.sent);
      const failure = f.text;
      const kept = supplyDone ? " Your deposit went through. Press the button again to continue." : "";
      send.release();
      if (!send.stopped()) setMessage({ tone: "error", text: `${failure}${kept}` });
    } finally {
      if (!send.stopped()) setBusy(false);
    }
  }

  const label = depositLeg ? "Deposit and borrow" : "Borrow";
  const hasStocks = stocks.length > 0;

  const notConnected = !wallet && !walletConn.conn;
  const wrongNetwork = Boolean(walletConn.conn) && !walletConn.onRightNetwork;

  return (
    <>
      {wrongNetwork ? (
        <div className="t-alert t-netbar" role="alert">
          <span data-testid="wrong-network">Switch your wallet to Base.</span>
          <button type="button" className="t-key" onClick={walletConn.onSwitch}>
            Switch network
          </button>
        </div>
      ) : null}
      <section className="t-panel" aria-label="Deposit and borrow" data-hydrated={hydrated}>
        <div className="t-top">
          <div className="t-tabs" role="tablist">
            {(["borrow", "withdraw"] as const).map((t) => (
              <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}>
                {t === "borrow" ? "Deposit and borrow" : "Withdraw"}
              </button>
            ))}
          </div>
        </div>
        {tab === "withdraw" ? (
          <WithdrawTab
            view={view}
            wallet={wallet}
            walletReady={walletReady}
            connected={!notConnected}
            onConnect={walletConn.onConnect}
            onChanged={() => {
              router.refresh();
              void refreshWalletStock(); // a withdraw brings stock back to the wallet
            }}
            readNow={() => loadGuard(view.address).catch(() => null)}
            lock={withdrawLock}
            busy={withdrawBusy}
            setBusy={setWithdrawBusy}
            blocked={busy || unknown !== null}
          />
        ) : (
        <div className="t-money">
          <div className="t-fields">
            <div className="t-field">
              <span className="lbl" id="deposit-stock">
                Stock
              </span>
              <div className="t-radios" role="radiogroup" aria-labelledby="deposit-stock">
                {stocks.map((s) => (
                  <button
                    key={s.reserveId}
                    type="button"
                    role="radio"
                    aria-checked={s.reserveId === reserveId}
                    disabled={depositDone !== null || borrowed}
                    onClick={() => {
                      setReserveId(s.reserveId);
                      setDepositText("");
                    }}
                  >
                    {s.symbol}
                  </button>
                ))}
              </div>
            </div>
            <div className="t-field">
              <div className="t-fieldHead">
                <label htmlFor="deposit-amount">1. Stock to deposit</label>
                <span className="t-headRight">
                  {knownStock !== null && knownStock !== "error" ? (
                    <span className="t-wallet" data-testid="deposit-wallet" title={`${formatUnits(knownStock, stockDecimals)} ${stock?.symbol ?? ""}`}>
                      {`In wallet: ${cutDecimals(knownStock, stockDecimals, 4)} ${stock?.symbol ?? ""}`}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="t-max"
                    data-testid="deposit-max"
                    aria-label={depositMax?.label ?? `Use all ${stock?.symbol ?? "stock"}`}
                    disabled={depositMax === null || depositDone !== null || borrowed}
                    onClick={() => {
                      if (depositMax !== null) setDepositText(depositMax.text);
                    }}
                  >
                    Max
                  </button>
                </span>
              </div>
              <div className="t-input">
                <input
                  id="deposit-amount"
                  inputMode="decimal"
                  placeholder="0.00"
                  value={depositDone ? depositDone.text : depositText}
                  disabled={depositDone !== null || borrowed}
                  onChange={(e) => setDepositText(e.target.value)}
                />
                <span>{stock?.symbol ?? ""}</span>
              </div>
              {helperText !== "" ? (
                <span className="help" data-testid="deposit-help">
                  {helperText}
                </span>
              ) : null}
              <BuyStock stock={stock} mode={mode} />
            </div>
            <div className="t-field">
              <div className="t-fieldHead">
                <label htmlFor="borrow-amount">2. USDC to borrow</label>
                <span className="t-headRight">
                  {safeState === "loading" || safeState === "ok" ? (
                    <span className="t-wallet" data-testid="borrow-can" title={safeState === "ok" && safeMax !== null ? `${formatUnits(safeMax, USDC_DECIMALS)} USDC` : undefined}>
                      {safeState === "ok" && safeMax !== null ? `You can borrow: ${cutDecimals(safeMax, USDC_DECIMALS, 2)} USDC` : "You can borrow: …"}
                    </span>
                  ) : null}
                  <button
                    type="button"
                    className="t-max"
                    data-testid="borrow-safe-max"
                    aria-label={safeState === "ok" && safeMax !== null ? `Borrow up to ${cutDecimals(safeMax, USDC_DECIMALS, 2)} USDC` : undefined}
                    disabled={safeState !== "ok" || safeMax === null || safeMax === 0n || borrowed}
                    onClick={() => {
                      if (safeMax !== null && safeMax > 0n) setBorrowText(formatUnits(safeMax, USDC_DECIMALS));
                    }}
                  >
                    {safeState === "none" ? "Enter a deposit first" : "Safe max"}
                  </button>
                </span>
              </div>
              <div className="t-input">
                <input id="borrow-amount" inputMode="decimal" placeholder="0.00" value={borrowText} disabled={borrowed} onChange={(e) => setBorrowText(e.target.value)} />
                <span>USDC</span>
              </div>
            </div>
            {REQUIRE_CONSENT ? (
              <label className="consent t-field" style={{ display: "flex", gap: 12, alignItems: "flex-start" }}>
                <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} style={{ width: 24, height: 24, flex: "none" }} />
                <span>
                  {BORROW_CONSENT_TEXT}{" "}
                  <a href="/terms" target="_blank" rel="noreferrer">
                    Terms
                  </a>
                </span>
              </label>
            ) : null}
            <RiskCard warning={riskNow} testIds={{ blocked: "borrow-blocked", room: "borrow-risk" }} />
            <div>
              {notConnected ? (
                <button type="button" className="t-cta-btn" onClick={walletConn.onConnect}>
                  Connect wallet
                </button>
              ) : (
                <>
                  <button type="button" className="t-cta-btn" disabled={!ready} onClick={submit}>
                    {busy ? "Working..." : !ready && nextMissing !== null ? nextMissing : label}
                  </button>
                  {busy ? (
                    <button type="button" className="t-key" onClick={onStop}>
                      Stop waiting
                    </button>
                  ) : null}
                </>
              )}
              {!hasStocks ? (
                <p className="t-note">There are no stocks to deposit right now.</p>
              ) : !walletReady ? (
                <p className="t-note">Connect your wallet to Base to continue.</p>
              ) : withdrawBusy || withdrawLock.unknown !== null ? (
                <p className="t-note" data-testid="borrow-other-open">
                  Wait for your withdrawal to finish.
                </p>
) : !consentOk ? (
                <p className="t-note">Tick the box above to continue.</p>
                            ) : gate.reason && !underLimit && !borrowed ? (
                <p className="t-note" data-testid="borrow-reason">
                  {gate.reason}
                </p>
              ) : null}
            </div>
            {unknown && !busy ? (
              <UnknownResult
                sent={unknown.sent}
                at={unknown.at}
                chainId={view.chainId}
                twice={unknown.stage === "borrow" && unknown.sent.step === "main" ? "borrow twice" : null}
                mode={view.mode}
                what={unknown.stage === "deposit" ? "The transaction for the deposit" : "The borrow"}
                onKnown={(result) => onKnown(unknown, result)}
                readAgain={() => readAgain(unknown)}
                onUnlock={onUnlock}
              />
            ) : null}
            {message ? (
              <p className="t-note" role={message.tone === "error" ? "alert" : "status"} data-testid="borrow-message">
                {message.text}
              </p>
            ) : null}
            {message?.tx ? <TxLine hash={message.tx} mode={view.mode} /> : null}
          </div>
          <div className="t-fields">
            <div className="t-after" data-testid="health-after">
              <span className="label">New health factor</span>
              <div className="pair">
                <span className="n">
                  <small>now</small>
                  <span className="now">{healthFactorText(view.healthFactor)}</span>
                </span>
                <span aria-label="to">→</span>
                <span className="n">
                  <span className={borrowed || shown === null || shown === "error" ? "next empty" : "next"} data-testid="health-after-value">
                    {borrowed ? "–" : shown === null ? "–" : shown === "error" ? "?" : healthFactorText(shown.after)}
                  </span>
                </span>
              </div>
              <span className="t-sub">
                {borrowed
                  ? "Done. Your new health factor is on the left."
                  : shown === "error"
                    ? AFTER_ERROR_TEXT
                    : "Liquidation happens at 1.00. This site won't let you borrow below 1.40."}
              </span>
            </div>
            <dl className="t-cost" data-testid="cost-box" aria-label="Cost">
              {costRows.map((row) => (
                <div key={row.label}>
                  <dt>{row.label}</dt>
                  <dd>
                    {row.value}
                    {row.note ? <small> {row.note}</small> : null}
                  </dd>
                </div>
              ))}
            </dl>
            {/* Only for an open loan (debt above zero): with none, the loan page says there is no loan. */}
            {view.rule.active || !(view.debtUnits > 0n) ? null : (
            <Link className="t-guardlink" href={`/loan/${view.address}`}>
              Turn on the guard for this loan
            </Link>
            )}
          </div>
        </div>
        )}
        <WalletBar w={walletConn} address={view.address} compact />
      </section>
    </>
  );
}
