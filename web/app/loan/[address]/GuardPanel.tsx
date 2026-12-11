"use client";

import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { formatUnits, type Hex } from "viem";
import {
  checkWallet,
  describeFailure,
  reasonOf,
  sentence,
  sendRevoke,
  sendSetRule,
  sendSetup,
  sendTopUp,
  SENT_FAILED_TEXT,
  signManagers,
  signPermit,
  type SignedManagers,
  type SignedPermit,
  type SentTx,
  type Wallet,
} from "@/lib/flows";
import { railPercent } from "@/lib/health";
import { amountText } from "@/lib/receiptView";
import {
  guardState,
  flowMessage,
  type FlowKind,
  turnOffPanelText,
  ruleThresholds,
  stateKey,
  positionMoved,
  type BannerAction,
  type GuardView,
} from "@/lib/guardView";
import {
  checkRule,
  DEFAULT_TARGET,
  DEFAULT_TRIGGER,
  defaultAllowance,
  parseAllowance,
  parseHundredths,
  toWad,
} from "@/lib/ruleInput";
import { UnknownResult } from "../../UnknownResult";
import { useWalletConnection, WalletBar } from "../../WalletConnection";
import { afterSetRuleText, raiseEffectText, restToWalletText, stressReachesTrigger, stressStillReachesText, warningApplies, type WeekendWarning } from "@/lib/weekendWarning";
import { PauseWarning } from "./PauseWarning";
import { ageOf, changeFromNow, changeIsOver, guardTrust, updatingSeconds } from "@/lib/guardLive";
import { parseGuardChange, parseGuardSent, switchesGuard, type GuardFlowEnd, type GuardSent } from "@/lib/guardSent";
import { newSendId, NO_ANSWER, UNLOCKED_ANYWAY_TEXT, UNLOCKED_TEXT, untilStopped } from "@/lib/sentTx";
import { contradictsRule } from "@/lib/plainRefusal";
import { useKept } from "../../useKept";
import { useLiveGuard } from "./useLiveGuard";
import "./loan-v5.css";
import { MoneyPanel, type MoneyTab } from "./MoneyPanel";
import { setupStart } from "@/lib/setupStart";
import { NO_DEBT, healthFactorText } from "@/lib/healthFactorText";
import { toSetup } from "./toSetup";
import { RuleFields, RuleStatement, SetupForm, type SetupDraft } from "./SetupForm";
import { useActiveEstimate, useEstimate } from "./useEstimate";
import { estimateLoanKey } from "@/lib/estimateLoanKey";
import { protectNeedUnits } from "@/lib/estimateText";
import { SETUP_SIGN_STEPS, signScreen, type SignStep } from "@/lib/signCopy";

type Flow = "setup" | "turnOff" | "topUp" | "changeRule";
type Phase = "check" | "checkFail" | "sig1" | "sig2" | "send" | "confirm" | "form" | "working" | "rejected" | "failed";
type Step = { kind: "idle" } | { kind: "flow"; flow: Flow; phase: Phase; detail?: string };

const IDLE: Step = { kind: "idle" };

/** What the notice calls the transaction, per flow. */
const SENT_WORDS: Record<Flow, string> = {
  setup: "The transaction to turn on the guard",
  turnOff: "The transaction to turn off the guard",
  topUp: "The transaction to raise your limit",
  changeRule: "The transaction to change your settings",
};

function decimalPercent(decimal: string): number {
  return Math.min(100, Math.max(0, ((Number(decimal) - 1) / 0.6) * 100));
}

export function Rail({ view }: { view: GuardView }) {
  const { trigger, target } = ruleThresholds(view);
  const hf = view.healthFactorWad;
  return (
    <div
      className="t-rail"
      role="img"
      aria-label={`Rail from 1.00 to 1.60. Liquidation at 1.00. Trigger at ${trigger}, target at ${target}, ${hf === null ? "no debt, so no health factor to show" : `health factor now ${view.healthFactor}`}.`}
    >
      <span className="lbl" style={{ left: `${decimalPercent(target)}%`, top: 0 }}>
        target {target}
      </span>
      <span className="tmark" style={{ left: `${decimalPercent(target)}%` }} aria-hidden="true" />
      <div className="slot">
        <span className="hatch" style={{ width: `${decimalPercent(trigger)}%` }} />
      </div>
      <span className="trip" style={{ left: `${decimalPercent(trigger)}%` }} aria-hidden="true" />
      {hf === null ? null : <span className="knob" style={{ left: `${railPercent(hf)}%` }} aria-hidden="true" />}
      <span className="end" style={{ left: 0 }}>
        1.00
      </span>
      <span className="lbl" style={{ left: `${decimalPercent(trigger)}%`, top: 58 }}>
        trigger {trigger}
      </span>
      <span className="end" style={{ right: 0 }}>
        1.60
      </span>
    </div>
  );
}

const BANNER_LABELS: Record<BannerAction, (v: GuardView) => string> = {
  turnOnAgain: () => "Turn guard on",
  leaveOff: () => "Leave it off",
  offAndOn: () => "Fix the guard",
  supplyMore: (v) => `Deposit more ${v.rule.stockSymbol}`,
  changeStock: () => "Change guarded stock",
  topUp: () => "Raise limit",
  topUpAllowance: () => "Raise guard limit",
};

function initialDraft(view: GuardView): SetupDraft {
  const first = view.holdings[0];
  return {
    reserveId: first?.reserveId ?? 0,
    trigger: DEFAULT_TRIGGER,
    target: DEFAULT_TARGET,
    allowance: first ? defaultAllowance(first.supplied, first.decimals) : "",
    consent: false,
  };
}

/** One send of a guard flow. `sent`: there was a hash. `stopped`: the user no longer waits for it. */
type GuardSend = { id: string; wallet: Wallet; sent: boolean; stopped: boolean };

/**
 * The loan page's controls: setup, rule, top-up, revoke, repay, withdraw and supply, and the guard status.
 * Every write goes through lib/flows.ts, which appends the Builder Code suffix (`suffix`, from the shared config).
 * Nothing here looks live unless it is: a button that cannot run is disabled and says why.
 */
export function GuardPanel({
  view: firstView,
  readAt,
  suffix,
  payLines,
  feePercent,
  warning = null,
  liquidated = false,
  afterHealth = null,
  protect = null,
}: {
  /** The guard as the page server read it. The panel reads it again by itself while the tab is open. */
  view: GuardView;
  /** When the page server read it (milliseconds). Missing: just now. */
  readAt?: number;
  suffix: Hex;
  /** What the borrower pays when the guard acts, one line per cap, from the same limits as the Terms page. */
  payLines: string[];
  /** The guard's fee cap in percent, from the same limits as the Terms page. */
  feePercent: string;
  warning?: WeekendWarning | null;
  /** The loan was liquidated: the plate says so instead of "Healthy". */
  liquidated?: boolean;
  /** Shown right under the health card (the Liquidated panel), above the forms. */
  afterHealth?: React.ReactNode;
  /** What a protect would do, as the page server read it with `view`. `runs`: it says that protect would run now. */
  protect?: { line: React.ReactNode; runs: boolean; refusal?: string | null } | null;
}) {
  const router = useRouter();
  const { read, readSoon, readNow } = useLiveGuard(firstView, readAt);
  // While reads fail, the line "Updating. Last checked N seconds ago." counts live (once a second); otherwise nothing ticks.
  const [, setTick] = useState(0);
  useEffect(() => {
    if (!read.failing) return;
    const id = setInterval(() => setTick((n) => n + 1), 1000);
    return () => clearInterval(id);
  }, [read.failing]);
  const view = read.view;
  // The last transaction of this panel that turns the guard on or off. A read from before it never counts for the guard's state.
  const [change, setChange] = useKept("guard-change", firstView, parseGuardChange);
  // A sent transaction whose result is not known yet. Both outlive this page, and nothing more can be sent here until the result is known.
  const [unknown, setUnknown] = useKept("guard-sent", firstView, parseGuardSent);
  // True once the page is interactive; the page tests wait for it before they click.
  const [hydrated, setHydrated] = useState(false);
  useEffect(() => setHydrated(true), []);
  const walletConn = useWalletConnection(view, suffix);
  // Nothing of the guard can be sent while the result of a sent transaction is not known: a second one could run too.
  const locked = unknown !== null;
  const walletReady = walletConn.walletReady && !locked;
  const wallet = locked ? null : walletConn.wallet;
  const [step, setStep] = useState<Step>(IDLE);
  const [message, setMessage] = useState<{ kind: FlowKind; text: string } | null>(null);
  const [draft, setDraft] = useState<SetupDraft>(() => initialDraft(view));
  // A setup slider held with a pointer: the estimate waits until it is let go.
  const [holding, setHolding] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const flowRef = useRef<HTMLDivElement>(null);
  const [topUpText, setTopUpText] = useState("");
  const [ruleDraft, setRuleDraft] = useState({ trigger: DEFAULT_TRIGGER, target: DEFAULT_TARGET });
  const [dismissed, setDismissed] = useState(false);
  const [supplyHint, setSupplyHint] = useState(false);
  // True while the change-rule form was opened by the warning's button: it then states what the new rule does.
  const [fromRaise, setFromRaise] = useState(false);
  // The trigger (hundredths) that the warning's button set, until the next flow starts.
  const [confirmedRaise, setConfirmedRaise] = useState<number | null>(null);
  const [moneyTab, setMoneyTab] = useState<MoneyTab>(() => (firstView.debtUnits === 0n ? "withdraw" : "repay"));
  const signed = useRef<{ managers?: SignedManagers; permit?: SignedPermit }>({});
  const stopWaiting = useRef<() => void>(() => {});
  const afterOff = useRef<"restart" | null>(null);
  // The send that set the last `change`. A late end of another send never takes it back.
  const changeOwner = useRef<string | null>(null);
  const moneyRef = useRef<HTMLDivElement>(null);

  const rule = view.rule;
  const stockHolding = view.holdings.find((h) => h.reserveId === rule.stockReserveId);
  const stockDecimals = stockHolding?.decimals ?? 8;

  // A rule that changes under the page (a refresh after a write) resets the screen's own state.
  useEffect(() => {
    setDismissed(false);
    setSupplyHint(false);
  }, [view.status.kind, view.cannotAct]);

  // Only after a transaction of the user. A read by the clock refreshes the page only when the loan's position changed (below).
  const refresh = useCallback(() => {
    readSoon();
    router.refresh();
  }, [router, readSoon]);

  // A read of this page that shows a new position (a rescue, a repay, a borrow): the page server reads the loan and its receipts again, so the
  // health card, the receipts and the guard's answer show the same chain. A read that changes only the guard's state reads nothing more.
  const shownPosition = useRef<{ hasLoan: boolean; debtUnits: bigint }>(firstView);
  // Counts the moves: the active rule's estimate is read again after each, never on interest alone.
  const [positionMoves, setPositionMoves] = useState(0);
  useEffect(() => {
    if (read.kind !== "now" || read.failing || !positionMoved(shownPosition.current, read.view)) return;
    shownPosition.current = read.view;
    setPositionMoves((n) => n + 1);
    router.refresh();
  }, [read, router]);

  /** One send. From the hash to the result the transaction is kept, so it outlives the page. */
  function sending(w: Wallet, end: GuardFlowEnd): GuardSend {
    const send: GuardSend = {
      id: newSendId(),
      sent: false,
      stopped: false,
      wallet: {
        ...w,
        provider: untilStopped(w.provider, () => send.stopped),
        onSent: (sent: SentTx | null) => {
          send.sent = true;
          if (sent) return keep(send, end, sent);
          setUnknown((now) => (now?.id === send.id ? null : now));
        },
      },
    };
    stopWaiting.current = () => {
      send.stopped = true;
      setUnknown((now) => now ?? { id: send.id, end, sent: NO_ANSWER, at: Date.now() });
      changed(end.flow, send.id);
    };
    return send;
  }

  /** The user does not wait for the wallet any longer: the transaction may be sent, or not. */
  function onStop() {
    setStep(IDLE);
    stopWaiting.current();
  }

  /** Keeps a sent transaction. One that turns the guard on or off is never replaced by one that does not. */
  function keep(send: GuardSend, end: GuardFlowEnd, sent: SentTx) {
    setUnknown((now) => (now !== null && switchesGuard(now.end.flow) && !switchesGuard(end.flow) ? now : { id: send.id, end, sent, at: Date.now() }));
    changed(end.flow, send.id);
  }

  /** Closes the step of this flow. A step of another flow, that the user opened since, stays. */
  const close = (flow: Flow) => setStep((now) => (now.kind === "flow" && now.flow !== flow ? now : IDLE));

  /** `send` and `end` are given where a transaction may have been sent. */
  function fail(flow: Flow, err: unknown, send?: GuardSend, end?: GuardFlowEnd) {
    const f = describeFailure(err);
    if (f.kind === "unknown") {
      if (!send || !end) throw new Error("a transaction was sent where none is expected");
      close(flow);
      setMessage(null);
      keep(send, end, f.sent);
      return readSoon();
    }
    // It did not run: the guard's state did not change. That also ends a wait that the user stopped, but never the lock of a newer send.
    if (send) {
      let newer = false;
      setUnknown((now) => {
        newer = now !== null && now.id !== send.id;
        return newer ? now : null;
      });
      if ((send.sent || send.stopped) && !newer && switchesGuard(flow) && changeOwner.current === send.id) setChange(null);
      if (send.stopped) return;
    }
    setStep({ kind: "flow", flow, phase: f.kind, detail: f.text });
  }

  /** A transaction that went through, or may: from here only a read that comes after it says whether the guard is on. */
  function changed(kind: FlowKind | Flow, owner: string | null = null) {
    changeOwner.current = owner;
    if (kind === "setup") setChange({ wantsActive: true, at: Date.now() });
    if (kind === "turnOff" || kind === "restart") setChange({ wantsActive: false, at: Date.now() });
  }

  /** After a transaction that went through. It never touches the step, nor the notice of another transaction. */
  function done(kind: FlowKind, text: string) {
    setMessage({ kind, text });
    setNotice(null);
    changed(kind);
    refresh();
  }

  /** What a flow does when its transaction went through: now, or later when its result becomes known. */
  function succeed(end: GuardFlowEnd) {
    switch (end.flow) {
      case "setup":
        return done("setup", "The guard is on.");
      case "topUp":
        return done("topUp", `The guard limit is now ${end.allowance} ${rule.stockSymbol}.`);
      case "changeRule":
        // The line with the guard's own amount waits for the page to read the guard again (the new trigger on the plate).
        setConfirmedRaise(end.raised ? end.trigger : null);
        return done("changeRule", `Your trigger is now ${(end.trigger / 100).toFixed(2)}, and your target is ${(end.target / 100).toFixed(2)}.`);
      case "turnOff": {
        afterOff.current = null;
        if (end.restart === null) return done("turnOff", "The guard is off.");
        const { reserveId, symbol, trigger, target } = end.restart;
        const stock = view.holdings.find((h) => h.reserveId === reserveId);
        const allowance = stock ? defaultAllowance(stock.supplied, stock.decimals) : "";
        setDraft({ reserveId, trigger: parseHundredths(trigger) ?? DEFAULT_TRIGGER, target: parseHundredths(target) ?? DEFAULT_TARGET, allowance, consent: false });
        done("restart", "The guard is off. Check your settings and turn it on again.");
        return setNotice(`Guard limit resets to the default: all your ${symbol} deposited (${allowance || "0"}). Trigger ${trigger} and target ${target} are filled in.`);
      }
      default: {
        const _exhaustive: never = end;
        return _exhaustive;
      }
    }
  }

  function onKnown(u: GuardSent, result: "success" | "failed") {
    setUnknown(null);
    if (result === "success") return succeed(u.end);
    if (switchesGuard(u.end.flow)) setChange(null);
    setMessage({ kind: "failed", text: SENT_FAILED_TEXT });
    readSoon();
  }

  /** A guard read that shows what this transaction was for. */
  const shows = (u: GuardSent, v: GuardView) => switchesGuard(u.end.flow) && v.rule.active === (u.end.flow === "setup");

  // A read that started after the transaction and shows what it was for makes its result known, also when no receipt can be read.
  useEffect(() => {
    if (unknown !== null && read.kind === "now" && (read.startedAt > unknown.at || ageOf(unknown.at) === Infinity) && shows(unknown, read.view)) onKnown(unknown, "success");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [read, unknown]);

  // The clock was set back behind the transaction: a read from before it must not count as one from after it.
  useEffect(() => {
    const moved = change && changeFromNow(change);
    if (moved) setChange(moved);
  }, [read, change, setChange]);

  // A read long after the transaction: the page that comes back later does not need it any more.
  useEffect(() => {
    if (change !== null && unknown === null && !changeFromNow(change) && changeIsOver(read, change)) setChange(null);
  }, [read, change, unknown, setChange]);

  /** The user asks again about a transaction whose result is not known. */
  async function readAgain(u: GuardSent): Promise<"known" | "read" | "failed"> {
    const now = await readNow();
    if (now === null) return "failed";
    if (!shows(u, now)) return "read";
    onKnown(u, "success");
    return "known";
  }

  function onUnlock(checked: boolean) {
    setUnknown(null);
    setMessage({ kind: "unlocked", text: checked ? UNLOCKED_TEXT : UNLOCKED_ANYWAY_TEXT });
  }

  // ---- setup -------------------------------------------------------------------------------------------------
  async function startSetup() {
    if (!wallet) return;
    signed.current = {};
    setMessage(null);
    setStep({ kind: "flow", flow: "setup", phase: "check" });
    try {
      const check = await checkWallet(wallet);
      setStep(check.ok ? { kind: "flow", flow: "setup", phase: "sig1" } : { kind: "flow", flow: "setup", phase: "checkFail", detail: check.reason });
    } catch (err) {
      setStep({ kind: "flow", flow: "setup", phase: "checkFail", detail: reasonOf(err) });
    }
  }

  const draftStock = view.holdings.find((h) => h.reserveId === draft.reserveId);
  const draftAllowance = draftStock ? parseAllowance(draft.allowance, draftStock.decimals) : null;
  // The setup estimate follows the draft's own stock, trigger, target and allowance; it is read only while setup is on screen.
  const loanKey = estimateLoanKey(view.debtUnits, view.holdings);
  const estimate = useEstimate(view.address, draft.reserveId, draft.trigger, draft.target, draftAllowance, !view.rule.active && view.holdings.length > 0, holding, loanKey);
  // The active rule's own estimate, read only while the guard is on and the status is plain "on".
  const activeEstimate = useActiveEstimate(
    view.address, rule.stockReserveId, Math.round(Number(rule.trigger) * 100), Math.round(Number(rule.target) * 100), view.rule.active && view.status.kind === "on",
    String(positionMoves),
  );

  async function signFirst() {
    if (!wallet) return;
    try {
      signed.current.managers = await signManagers(wallet);
      setStep({ kind: "flow", flow: "setup", phase: "sig2" });
    } catch (err) {
      fail("setup", err);
    }
  }

  async function signSecond() {
    if (!wallet || draftAllowance === null) return;
    try {
      signed.current.permit = await signPermit(wallet, draft.reserveId, draftAllowance);
      setStep({ kind: "flow", flow: "setup", phase: "send" });
    } catch (err) {
      fail("setup", err);
    }
  }

  async function sendSetupTx() {
    const { managers, permit } = signed.current;
    if (!wallet || !managers || !permit) return;
    const end = { flow: "setup" } as const;
    const send = sending(wallet, end);
    setStep({ kind: "flow", flow: "setup", phase: "working" });
    try {
      await sendSetup(send.wallet, { managers, permit, trigger: toWad(draft.trigger), target: toWad(draft.target) });
      close("setup");
      succeed(end);
    } catch (err) {
      fail("setup", err, send, end);
    }
  }

  // ---- turn guard off (one signature, one transaction) ---------------------------------------------------------
  async function turnOff() {
    if (!wallet) return;
    const end: GuardFlowEnd = {
      flow: "turnOff",
      restart: afterOff.current === "restart" ? { reserveId: rule.stockReserveId, symbol: rule.stockSymbol, trigger: rule.trigger, target: rule.target } : null,
    };
    const send = sending(wallet, end);
    setStep({ kind: "flow", flow: "turnOff", phase: "working" });
    try {
      await sendRevoke(send.wallet, await signPermit(wallet, rule.stockReserveId, 0n));
      close("turnOff");
      succeed(end);
    } catch (err) {
      fail("turnOff", err, send, end);
    }
  }

  // ---- top-up (one permit, one transaction) --------------------------------------------------------------------
  const topUpUnits = parseAllowance(topUpText, stockDecimals);

  function openTopUp() {
    setTopUpText(defaultAllowance(view.supplied, stockDecimals));
    setStep({ kind: "flow", flow: "topUp", phase: "form" });
    setTimeout(() => {
      flowRef.current?.scrollIntoView({ block: "start" });
      document.getElementById("topup")?.focus({ preventScroll: true });
    }, 0);
  }

  async function topUp() {
    if (!wallet || topUpUnits === null) return;
    const end = { flow: "topUp", allowance: topUpText } as const;
    const send = sending(wallet, end);
    setStep({ kind: "flow", flow: "topUp", phase: "working" });
    try {
      await sendTopUp(send.wallet, await signPermit(wallet, rule.stockReserveId, topUpUnits));
      close("topUp");
      succeed(end);
    } catch (err) {
      fail("topUp", err, send, end);
    }
  }

  // ---- change settings (one transaction, no signature) ------------------------------------------------------------
  function openChangeRule() {
    if (locked) return;
    setFromRaise(false);
    setConfirmedRaise(null);
    setRuleDraft({ trigger: parseHundredths(rule.trigger) ?? DEFAULT_TRIGGER, target: parseHundredths(rule.target) ?? DEFAULT_TARGET });
    setStep({ kind: "flow", flow: "changeRule", phase: "form" });
  }

  // The warning's button opens the same change-rule form with the prefilled values; the borrower can edit both.
  function openRaiseTrigger(trigger: number, target: number) {
    if (locked) return;
    setFromRaise(true);
    setConfirmedRaise(null);
    setRuleDraft({ trigger, target });
    setStep({ kind: "flow", flow: "changeRule", phase: "form" });
  }

  async function changeRule() {
    if (!wallet) return;
    const end = { flow: "changeRule", ...ruleDraft, raised: fromRaise } as const;
    const send = sending(wallet, end);
    setStep({ kind: "flow", flow: "changeRule", phase: "working" });
    try {
      await sendSetRule(send.wallet, toWad(ruleDraft.trigger), toWad(ruleDraft.target));
      close("changeRule");
      succeed(end);
    } catch (err) {
      fail("changeRule", err, send, end);
    }
  }

  // ---- banner actions -----------------------------------------------------------------------------------------
  function openMoney(tab: MoneyTab) {
    setMoneyTab(tab);
    moneyRef.current?.scrollIntoView({ block: "start" });
    moneyRef.current?.focus({ preventScroll: true });
  }

  /** A press of a switch side: a fix, a turn-off (plain or the two-step restore), or nothing. */
  function onSwitchPress(side: "on" | "off") {
    if (locked) return;
    const press = gs[side];
    if (press.kind === "turnOff") {
      afterOff.current = press.restart ? "restart" : null;
      return setStep({ kind: "flow", flow: "turnOff", phase: "confirm" });
    }
    if (press.kind === "fix") onBannerAction(press.action);
  }

  function onBannerAction(a: BannerAction) {
    if (locked && a !== "leaveOff" && a !== "supplyMore") return;
    switch (a) {
      case "turnOnAgain":
      case "topUp":
      case "topUpAllowance":
        return openTopUp();
      case "leaveOff":
        return setDismissed(true);
      case "offAndOn":
      case "changeStock":
        afterOff.current = "restart";
        return setStep({ kind: "flow", flow: "turnOff", phase: "confirm" });
      case "supplyMore":
        setSupplyHint(true);
        return openMoney("supply");
      default: {
        const _exhaustive: never = a;
        return _exhaustive;
      }
    }
  }

  // ---- view ---------------------------------------------------------------------------------------------------
  const on = rule.active;
  const trust = guardTrust(read, change);
  const updating = trust === "quiet" ? updatingSeconds(read) : null;
  // The loan lost its debt while the tab was open: the plate says "No debt" until the page server's new read arrives.
  const debtGone = firstView.hasLoan && !view.hasLoan;
  const gs = guardState(view, protectNeedUnits(activeEstimate, stockDecimals), trust, read.startedAt, { debtGone, liquidated });
  const { banner, word, plate } = gs;
  // A loan with no debt, read just now: "No debt" says it all, so no "Healthy" plate and no trigger rail. After a liquidation, or a debt lost while
  // the tab was open, the plate stays (it says what happened); while a read is going or failing, the page keeps what it showed.
  const quietNoDebt = trust === "now" && view.debtUnits === 0n && !liquidated && !debtGone;
  const shownMessage = message ? flowMessage(message.kind, message.text, gs, rule.active) : null;
  const flow = step.kind === "flow" ? step : null;

  // A new signing step moves the focus to its heading, so a screen reader starts there.
  const signPhase = flow?.flow === "setup" ? signStepOf(flow.phase) : null;
  useEffect(() => {
    if (signPhase === null) return;
    const t = setTimeout(() => document.getElementById(SIGN_STEP_ID)?.focus(), 0);
    return () => clearTimeout(t);
  }, [signPhase]);

  const afterRaise = afterSetRuleText(view.protectPreview, { symbol: rule.stockSymbol, decimals: stockDecimals });
  const restToWallet = restToWalletText(view.protectPreview, rule.stockSymbol);

  const start = setupStart({ hasLoan: view.hasLoan, holdings: view.holdings.length, walletReady: walletConn.walletReady });

  const connectBar = <WalletBar w={walletConn} address={view.address} />;

  return (
    <>
      <section className="t-panel" aria-label="Health and guard" data-hydrated={hydrated}>
        <span className="screw tl" aria-hidden="true" />
        <span className="screw tr" aria-hidden="true" />
        <span className="screw bl" aria-hidden="true" />
        <span className="screw br" aria-hidden="true" />
        <div className="t-top">
          <div className="t-well">
            <div className="top">
              <span className="label">Health factor</span>
              {view.label ? <span className="t-tag">{view.label}</span> : null}
            </div>
            <div className="t-hf-row">
              <span className={healthFactorText(view.healthFactor) === NO_DEBT ? "t-hf-none" : "t-hf"} data-testid="health-factor">
                {healthFactorText(view.healthFactor)}
              </span>
              {quietNoDebt ? null : (
                <span className={`t-status ${plate.tone}`} data-testid="guard-plate">
                  <i aria-hidden="true" />
                  {plate.word}
                </span>
              )}
            </div>
            <span className="t-sub">{`Your loan. Liquidation at 1.00.${view.debtUnits > 0n ? ` Debt ${amountText(view.debtUnits, 6, 2)} USDC.` : ""}`}</span>
            {updating !== null ? (
              <span className="t-sub" role="status" data-testid="guard-updating">
                {`Updating. Last checked ${updating} seconds ago.`}
              </span>
            ) : null}
          </div>
          <div className="t-switchbox">
            {on ? (
              <>
                <div className="t-switch" role="group" aria-label="Guard switch" aria-describedby={word ? "guard-switch-word" : undefined}>
                  <button
                    type="button"
                    aria-pressed={gs.sw === "on"}
                    disabled={!walletReady || gs.onDisabled}
                    aria-describedby={gs.onDisabled && banner ? "guard-banner-text" : undefined}
                    onClick={() => onSwitchPress("on")}
                  >
                    On
                  </button>
                  <button type="button" aria-pressed={gs.sw === "off"} disabled={!walletReady} onClick={() => onSwitchPress("off")}>
                    Off
                  </button>
                </div>
                {word ? (
                  <strong className="t-word" id="guard-switch-word" data-testid="guard-word">
                    {word}
                  </strong>
                ) : null}
              </>
            ) : (
              <>
                <strong className="t-offtag" data-testid="guard-word">
                  {word ?? "Guard off"}
                </strong>
                {walletConn.isOwner && view.hasLoan && gs.known && !flow ? (
                  <button type="button" className="t-cta-btn t-plate-setup" data-testid="plate-setup" onClick={toSetup}>
                    Turn on the guard
                  </button>
                ) : null}
              </>
            )}
          </div>
        </div>
        {quietNoDebt ? null : <Rail view={view} />}
        {connectBar}
      </section>
      {afterHealth}

      {banner && (!dismissed || !gs.known) ? (
        <div className="t-banner" role="status" data-testid="guard-banner">
          <p id="guard-banner-text">{banner.text}</p>
          {banner.actions.map((a) => (
            <button key={a} type="button" disabled={a !== "leaveOff" && a !== "supplyMore" && !walletReady} onClick={() => onBannerAction(a)}>
              {BANNER_LABELS[a](view)}
            </button>
          ))}
        </div>
      ) : null}

      {on && view.debtUnits === 0n && !debtGone ? (
        liquidated ? (
          <p className="t-alert" role="status" data-testid="liquidated-guard-on">
            A liquidator closed this loan. The guard is still on.
          </p>
        ) : (
          <p className="t-alert" role="status" data-testid="repaid-guard-on">
            Your loan is repaid. You can leave the guard on: it has nothing to do until you borrow again.
          </p>
        )
      ) : null}

      {warning && gs.known && view.status.kind === "on" && warningApplies(warning, rule.trigger) ? (
        <PauseWarning
          warning={warning}
          rule={rule}
          bounds={view.bounds}
          walletReady={walletReady}
          formOpen={flow?.flow === "changeRule"}
          onRaise={openRaiseTrigger}
        />
      ) : null}

      {supplyHint && gs.known && !gs.canAct ? (
        <p className="t-alert" role="status" data-testid="supply-hint">
          {`Use the form below to deposit more ${rule.stockSymbol}.`}
        </p>
      ) : null}

      {unknown && !(flow?.phase === "working" && flow.flow === unknown.end.flow) ? (
        <UnknownResult
          sent={unknown.sent}
          at={unknown.at}
          chainId={view.chainId}
          twice={null}
          mode={view.mode}
          what={SENT_WORDS[unknown.end.flow]}
          onKnown={(result) => onKnown(unknown, result)}
          readAgain={() => readAgain(unknown)}
          onUnlock={onUnlock}
        />
      ) : null}

      {shownMessage ? (
        <p className="t-alert" role="status" data-testid="guard-message">
          {shownMessage}
        </p>
      ) : null}

      {gs.showPlan && confirmedRaise !== null && rule.trigger === (confirmedRaise / 100).toFixed(2) && afterRaise ? (
        <p className="t-alert" role="status" data-testid="after-setrule">
          {afterRaise}
        </p>
      ) : null}

      {gs.showPlan && restToWallet ? (
        <p className="t-alert" role="status" data-testid="rest-to-wallet">
          {restToWallet}
        </p>
      ) : null}

      {flow ? (
        <div ref={flowRef}>
        <FlowPanel
          flow={flow}
          view={view}
          draft={draft}
          draftAllowance={draftAllowance}
          topUpText={topUpText}
          topUpUnits={topUpUnits}
          onTopUpText={setTopUpText}
          ruleDraft={ruleDraft}
          onRuleDraft={setRuleDraft}
          walletReady={walletReady}
          restart={afterOff.current === "restart"}
          canAct={gs.canAct && !locked && flow.phase !== "failed"}
          actions={{ startSetup, signFirst, signSecond, sendSetupTx, turnOff, topUp, changeRule }}
          stressNote={
            fromRaise && warning?.stress && stressReachesTrigger(ruleDraft.target, rule.trigger, warning.stress.percent)
              ? stressStillReachesText({ stressPercent: warning.stress.percent, currentTrigger: rule.trigger, target: ruleDraft.target })
              : null
          }
          effect={
            fromRaise
              ? raiseEffectText({ stock: rule.stockSymbol, trigger: ruleDraft.trigger, target: ruleDraft.target, healthFactorNow: view.healthFactor, feePercent })
              : null
          }
          onStop={onStop}
          onBack={() => {
            afterOff.current = null;
            setStep(IDLE);
          }}
        />
        </div>
      ) : !on && !view.hasLoan ? null : !on ? (
        <SetupForm
          stocks={view.holdings}
          bounds={view.bounds}
          draft={draft}
          healthFactor={view.healthFactor}
          stockIsOnlyCollateral={view.stockIsOnlyCollateral && view.debtUnits > 0n}
          canStart={start.canStart && !locked}
          startReason={start.reason}
          payLines={payLines}
          estimate={estimate}
          notice={notice ?? (view.holdings.length === 0 ? "There's no stock in this loan for the guard to sell." : null)}
          onDraft={(next) => {
            const stock = view.holdings.find((h) => h.reserveId === next.reserveId);
            setDraft(next.reserveId !== draft.reserveId && stock ? { ...next, allowance: defaultAllowance(stock.supplied, stock.decimals) } : next);
          }}
          onStart={startSetup}
          onHold={setHolding}
        />
      ) : (
        <section className="t-section" aria-label="Guard settings">
          <dl className="t-plates">
            <div>
              <dt>Trigger</dt>
              <dd data-testid="plate-trigger">{rule.trigger}</dd>
            </div>
            <div>
              <dt>Target</dt>
              <dd data-testid="plate-target">{rule.target}</dd>
            </div>
            <div>
              <dt>Guarded stock</dt>
              <dd data-testid="plate-stock">{rule.stockSymbol}</dd>
            </div>
            <div>
              <dt>Guard limit left</dt>
              <dd data-testid="plate-allowance">
                {formatUnits(view.allowanceLeft, stockDecimals)} {rule.stockSymbol}
              </dd>
            </div>
          </dl>
          <div className="t-actions">
            <button type="button" className="t-key" disabled={!walletReady} onClick={openChangeRule}>
              Change settings
            </button>
            <button type="button" className="t-key" disabled={!walletReady} onClick={openTopUp}>
              Raise guard limit
            </button>
            <button type="button" className="t-key" onClick={() => openMoney(view.debtUnits > 0n ? "repay" : "withdraw")}>
              Repay or withdraw
            </button>
            <button type="button" className="t-key" disabled={!walletReady} onClick={() => onSwitchPress("off")}>
              Turn guard off
            </button>
          </div>
        </section>
      )}

      <div ref={moneyRef} tabIndex={-1}>
        <MoneyPanel view={view} wallet={walletConn.wallet} walletReady={walletConn.walletReady} tab={moneyTab} onTab={setMoneyTab} onChanged={refresh} readNow={readNow} />
      </div>
      {protect && gs.known && !(protect.refusal && contradictsRule(protect.refusal, rule.active)) && (gs.showPlan || !protect.runs) && stateKey(view) === stateKey(firstView) && !positionMoved(view, firstView)
        ? protect.line
        : null}
    </>
  );
}

type Actions = {
  startSetup: () => void;
  signFirst: () => void;
  signSecond: () => void;
  sendSetupTx: () => void;
  turnOff: () => void;
  topUp: () => void;
  changeRule: () => void;
};

/** The step panel of one flow: a plain summary of what is signed or sent, and the button for it. */
const SIGN_STEP_ID = "sign-step";
/** The signing step a setup phase shows; the wait for the transaction stays on the last step. */
function signStepOf(phase: Phase): SignStep | null {
  return phase === "sig1" ? "managers" : phase === "sig2" ? "permit" : phase === "send" || phase === "working" ? "send" : null;
}

function FlowPanel(props: {
  flow: { flow: Flow; phase: Phase; detail?: string };
  view: GuardView;
  draft: SetupDraft;
  draftAllowance: bigint | null;
  topUpText: string;
  topUpUnits: bigint | null;
  onTopUpText: (v: string) => void;
  ruleDraft: { trigger: number; target: number };
  onRuleDraft: (v: { trigger: number; target: number }) => void;
  walletReady: boolean;
  restart: boolean;
  canAct: boolean;
  actions: Actions;
  /** What the new rule does, shown in the change-rule form when the warning's button opened it. */
  effect: string | null;
  /** Shown under the effect line when the stress still reaches the current trigger at the draft target. */
  stressNote: string | null;
  onBack: () => void;
  /** Stops the wait for the wallet. */
  onStop: () => void;
}) {
  const { flow, view, draft, actions } = props;
  const symbol = flow.flow === "setup" ? (view.holdings.find((h) => h.reserveId === draft.reserveId)?.symbol ?? "") : view.rule.stockSymbol;
  const retry: Record<Flow, () => void> = {
    setup: actions.startSetup,
    turnOff: actions.turnOff,
    topUp: actions.topUp,
    changeRule: actions.changeRule,
  };

  const panelWords = turnOffPanelText({ restart: props.restart, canAct: props.canAct });
  let text: string;
  let note: string | null = null;
  let button: { label: string; on: () => void; disabled?: boolean } | null = null;
  // The setup signing screens: a numbered heading, their own words, and the steps this path really has.
  const signing = flow.flow === "setup" ? signStepOf(flow.phase) : null;
  const sign = signing === null ? null : signScreen(signing, { steps: SETUP_SIGN_STEPS, limit: props.draft.allowance, symbol });

  switch (flow.phase) {
    case "check":
      text = "Checking that your wallet can sign";
      break;
    case "checkFail":
      text = `Your wallet can't sign these permissions. ${sentence(flow.detail ?? "")}`;
      button = { label: "Try again", on: actions.startSetup, disabled: !props.walletReady };
      break;
    case "sig1":
    case "sig2":
    case "send": {
      const on = { sig1: actions.signFirst, sig2: actions.signSecond, send: actions.sendSetupTx }[flow.phase];
      text = sign?.lines[0] ?? "";
      note = sign?.lines[1] ?? null;
      button = { label: sign?.button ?? "", on, disabled: !props.walletReady };
      break;
    }
    case "confirm":
      text = panelWords.text;
      note = panelWords.note;
      button = { label: "Turn guard off", on: actions.turnOff, disabled: !props.walletReady };
      break;
    case "form":
      text = "";
      break;
    case "working":
      text = "Confirm in your wallet.";
      break;
    case "rejected":
    case "failed":
      text = flow.detail ?? "";
      button = { label: "Try again", on: retry[flow.flow], disabled: !props.walletReady };
      break;
    default: {
      const _exhaustive: never = flow.phase;
      return _exhaustive;
    }
  }

  const screws = (
    <>
      <span className="screw tl" aria-hidden="true" />
      <span className="screw tr" aria-hidden="true" />
      <span className="screw bl" aria-hidden="true" />
      <span className="screw br" aria-hidden="true" />
    </>
  );

  if (flow.flow === "topUp" && flow.phase === "form") {
    const valid = props.topUpUnits !== null;
    const stockDecimals = view.holdings.find((h) => h.reserveId === view.rule.stockReserveId)?.decimals ?? 8;
    return (
      <section className="t-panel t-formplate" aria-label="Raise the guard limit">
        {screws}
        <div className="t-formcols">
          <div className="t-fields">
            <p className="t-formtitle">Sign once, then send one transaction.</p>
            <div className="t-field">
              <label htmlFor="topup">New guard limit</label>
              <div className="t-input">
                <input id="topup" inputMode="decimal" value={props.topUpText} onChange={(e) => props.onTopUpText(e.target.value)} />
                <span>{view.rule.stockSymbol}</span>
                <button type="button" className="t-max" onClick={() => props.onTopUpText(defaultAllowance(view.supplied, stockDecimals))}>
                  All my {view.rule.stockSymbol}
                </button>
              </div>
              <span className="help">The most {view.rule.stockSymbol} the guard may use from now on. This replaces your current limit.</span>
            </div>
          </div>
          <div className="t-card t-result">
            <strong>After this change</strong>
            <p className="note">{`The guard will be able to use up to ${props.topUpText || "0"} ${view.rule.stockSymbol}, only to repay your loan.`}</p>
            <div className="t-actions">
              <button type="button" className="t-cta-btn" disabled={!valid || !props.walletReady} onClick={actions.topUp}>
                Raise limit
              </button>
              <button type="button" className="t-key" onClick={props.onBack}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  if (flow.flow === "changeRule" && flow.phase === "form") {
    const check = checkRule(props.ruleDraft.trigger, props.ruleDraft.target, view.bounds);
    return (
      <section className="t-panel t-formplate" aria-label="Change settings">
        {screws}
        <div className="t-formcols">
          <div className="t-fields">
            <p className="t-formtitle">Send one transaction. No signature needed.</p>
            <RuleFields
              trigger={props.ruleDraft.trigger}
              target={props.ruleDraft.target}
              healthFactor={view.healthFactor}
              bounds={view.bounds}
              disabled={false}
              onChange={props.onRuleDraft}
            />
          </div>
          <div className="t-card t-result">
            <strong>What these settings do</strong>
            <RuleStatement
              trigger={props.ruleDraft.trigger}
              target={props.ruleDraft.target}
              allowance={formatUnits(view.allowanceLeft, view.holdings.find((h) => h.reserveId === view.rule.stockReserveId)?.decimals ?? 8)}
              symbol={view.rule.stockSymbol}
            />
            {props.effect !== null && check.ok ? (
              <p className="note" data-testid="raise-effect">
                {props.effect}
              </p>
            ) : null}
            {props.effect !== null && check.ok && props.stressNote !== null ? (
              <p className="note" data-testid="raise-stress-note">
                {props.stressNote}
              </p>
            ) : null}
            <div className="t-actions">
              <button type="button" className="t-cta-btn" disabled={!check.ok || !props.walletReady} onClick={actions.changeRule}>
                Change settings
              </button>
              <button type="button" className="t-key" onClick={props.onBack}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      </section>
    );
  }

  return (
    <section className="t-card t-steps" aria-label={flow.flow === "turnOff" ? panelWords.title : "Turn the guard on"}>
      {sign ? (
        <h3 id={SIGN_STEP_ID} className="t-signstep" tabIndex={-1} data-testid="sign-step">
          {sign.heading}
        </h3>
      ) : null}
      <p role="status" data-testid="flow-text">
        {text}
      </p>
      {note ? (
        <p className="note" data-testid="flow-note">
          {note}
        </p>
      ) : null}
      <div className="t-actions">
        {button ? (
          <button type="button" className="t-cta-btn" disabled={button.disabled} onClick={button.on}>
            {button.label}
          </button>
        ) : null}
        {flow.phase === "working" ? (
          <button type="button" className="t-key" onClick={props.onStop}>
            Stop waiting
          </button>
        ) : (
          <button type="button" className="t-key" onClick={props.onBack}>
            {flow.flow === "setup" ? "Back" : flow.flow === "turnOff" ? panelWords.cancel : "Cancel"}
          </button>
        )}
      </div>
    </section>
  );
}
