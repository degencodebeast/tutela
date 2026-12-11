import type { Address } from "viem";
import { plainRefusal } from "./plainRefusal";
import type { GuardTrust } from "./guardLive";
import { boundsFromWad, defaultAllowance, type RuleBounds } from "./ruleInput";

const CANNOT_ACT = ["allowance", "stock", "cap", "waits", "stockOff", "stockCapped"] as const;
/**
 * What a loan-under-1 refusal needs, from the server: the borrower tops up (allowance), supplies (stock) or repays (cap); or it clears by
 * itself (waits). With any status of an active rule: the stock is off for good (stockOff), or its cap is under the smallest normal repay (stockCapped).
 */
export type CannotAct = (typeof CANNOT_ACT)[number];

/** Statuses under which the guard would act, now or later, if its stock allowed it. */
const MAY_ACT: readonly unknown[] = ["on", "waiting", "stockPaused", "pricesTooOld"];

export type StatusKind =
  | "off"
  | "stopped"
  | "approvalsRemoved"
  | "notEnoughStock"
  | "allowanceTooLow"
  | "stockPaused"
  | "pricesTooOld"
  | "waiting"
  | "stuck"
  | "on";

const STATUS_KINDS: readonly StatusKind[] = [
  "off", "stopped", "approvalsRemoved", "notEnoughStock", "allowanceTooLow", "stockPaused", "pricesTooOld", "waiting", "stuck", "on",
];

/** A normal wait of the guard: the cooldown after a protect that reached the target, or a window whose repay budget is used. */
export type Wait =
  | { kind: "cooldown"; endsAt: number }
  | { kind: "window"; endsAt: number; budgetLeft: bigint; minRepay: bigint };

export type Holding = { reserveId: number; symbol: string; decimals: number; supplied: bigint; underlying: Address };

export type GuardView = {
  /** The loan's whole collateral is one stock (the server says so from reads it already made). False from an older server. */
  stockIsOnlyCollateral: boolean;
  address: Address;
  mode: string;
  label: string | null;
  hasLoan: boolean;
  /** Health factor, rounded down to two decimals; null when the address has no loan. */
  healthFactor: string | null;
  /** The exact health factor, 18 decimals; null when the address has no loan. */
  healthFactorWad: bigint | null;
  chainId: number;
  guard: Address;
  spoke: Address;
  giver: Address;
  taker: Address;
  usdcToken: Address;
  /** The contract's own bounds for the rule, in hundredths. */
  bounds: RuleBounds;
  rule: { active: boolean; trigger: string; target: string; stockReserveId: number; stockSymbol: string };
  approvals: { giver: boolean; taker: boolean };
  allowanceLeft: bigint;
  supplied: bigint;
  minSlice: bigint;
  debtUnits: bigint;
  holdings: Holding[];
  status: { kind: StatusKind; stock?: string };
  stuckReason: string | null;
  /** Set by the server when the guard cannot act until the borrower lifts a limit; null when the field is missing (an older server). */
  cannotAct: CannotAct | null;
  /** Set exactly when the status is "waiting". */
  wait: Wait | null;
  /** What protect would repay (USDC units) and sell (stock units) right now, from the guard's own previewProtect; null when it would not run. */
  protectPreview: ProtectPreview | null;
};

/** restToWallet: Aave takes no new supply of the guarded stock now, so the unsold rest goes to the borrower's wallet, not back into the loan. */
export type ProtectPreview = { repay: bigint; slice: bigint; restToWallet: boolean };

function parsePreview(v: unknown): ProtectPreview | null {
  if (!isRecord(v)) return null;
  const flag = v.restToWallet ?? false;
  if (typeof flag !== "boolean") throw new Error("bad protectPreview.restToWallet in server response");
  return { repay: units(v.repay, "protectPreview.repay"), slice: units(v.slice, "protectPreview.slice"), restToWallet: flag };
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function str(v: unknown, what: string): string {
  if (typeof v !== "string") throw new Error(`bad ${what} in server response`);
  return v;
}

function addr(v: unknown, what: string): Address {
  const s = str(v, what);
  if (!/^0x[0-9a-fA-F]{40}$/.test(s)) throw new Error(`bad ${what} in server response`);
  return s as Address;
}

function units(v: unknown, what: string): bigint {
  const s = str(v, what);
  if (!/^\d+$/.test(s)) throw new Error(`bad ${what} in server response`);
  return BigInt(s);
}

function num(v: unknown, what: string): number {
  if (typeof v !== "number" || !Number.isInteger(v)) throw new Error(`bad ${what} in server response`);
  return v;
}

function parseWait(v: unknown): Wait {
  if (!isRecord(v)) throw new Error("bad wait in server response");
  const endsAt = num(v.endsAt, "wait.endsAt");
  if (v.kind === "cooldown") return { kind: "cooldown", endsAt };
  if (v.kind === "window") return { kind: "window", endsAt, budgetLeft: units(v.budgetLeft, "wait.budgetLeft"), minRepay: units(v.minRepay, "wait.minRepay") };
  throw new Error("bad wait kind in server response");
}

/** Parses the Go server's /api/guard response at the boundary. */
export function parseGuardView(raw: unknown): GuardView {
  if (!isRecord(raw) || !isRecord(raw.rule) || !isRecord(raw.approvals) || !isRecord(raw.status) || !Array.isArray(raw.holdings)) {
    throw new Error("bad server response");
  }
  const sentKind = raw.status.kind;
  if (typeof sentKind !== "string" || !STATUS_KINDS.includes(sentKind as StatusKind)) throw new Error("bad status in server response");
  // The server reads whether the stock is off for every status. A stock that is off for good wins over any status of an active rule:
  // the guard will never act on it again, whatever it waits for now.
  const kind = (raw.cannotAct === "stockOff" && sentKind !== "off") || (raw.cannotAct === "stockCapped" && MAY_ACT.includes(sentKind)) ? "stuck" : sentKind;
  if (typeof raw.hasLoan !== "boolean" || typeof raw.rule.active !== "boolean") throw new Error("bad server response");
  if (typeof raw.approvals.giver !== "boolean" || typeof raw.approvals.taker !== "boolean") throw new Error("bad approvals");
  if (!isRecord(raw.limits)) throw new Error("bad limits in server response");
  const bounds = boundsFromWad({
    minTriggerWad: units(raw.limits.minTriggerWad, "minTriggerWad"),
    maxTriggerWad: units(raw.limits.maxTriggerWad, "maxTriggerWad"),
    minTargetGapWad: units(raw.limits.minTargetGapWad, "minTargetGapWad"),
    maxTargetWad: units(raw.limits.maxTargetWad, "maxTargetWad"),
  });
  return {
    bounds,
    address: addr(raw.address, "address"),
    mode: str(raw.mode, "mode"),
    label: typeof raw.label === "string" ? raw.label : null,
    hasLoan: raw.hasLoan,
    healthFactor: typeof raw.healthFactor === "string" ? raw.healthFactor : null,
    healthFactorWad: typeof raw.healthFactorWad === "string" && /^\d+$/.test(raw.healthFactorWad) ? BigInt(raw.healthFactorWad) : null,
    chainId: num(raw.chainId, "chainId"),
    guard: addr(raw.guard, "guard"),
    spoke: addr(raw.spoke, "spoke"),
    giver: addr(raw.giver, "giver"),
    taker: addr(raw.taker, "taker"),
    usdcToken: addr(raw.usdcToken, "usdcToken"),
    rule: {
      active: raw.rule.active,
      trigger: str(raw.rule.trigger, "trigger"),
      target: str(raw.rule.target, "target"),
      stockReserveId: num(raw.rule.stockReserveId, "stockReserveId"),
      stockSymbol: str(raw.rule.stockSymbol, "stockSymbol"),
    },
    approvals: { giver: raw.approvals.giver, taker: raw.approvals.taker },
    allowanceLeft: units(raw.allowanceLeft, "allowanceLeft"),
    supplied: units(raw.supplied, "supplied"),
    minSlice: units(raw.minSlice, "minSlice"),
    debtUnits: units(raw.debtUnits, "debtUnits"),
    stockIsOnlyCollateral: raw.stockIsOnlyCollateral === true,
    holdings: raw.holdings.map((h): Holding => {
      if (!isRecord(h)) throw new Error("bad holding in server response");
      return { reserveId: num(h.reserveId, "reserveId"), symbol: str(h.symbol, "symbol"), decimals: num(h.decimals, "decimals"), supplied: units(h.supplied, "supplied"), underlying: addr(h.underlying, "underlying") };
    }),
    status: { kind: kind as StatusKind, ...(typeof raw.status.stock === "string" ? { stock: raw.status.stock } : {}) },
    stuckReason: typeof raw.stuckReason === "string" ? raw.stuckReason : null,
    cannotAct: CANNOT_ACT.find((c) => c === raw.cannotAct) ?? null,
    wait: parseWait_(raw, kind),
    protectPreview: parsePreview(raw.protectPreview),
  };
}

function parseWait_(raw: Record<string, unknown>, kind: string): Wait | null {
  if (kind === "waiting") return parseWait(raw.wait);
  return null;
}

/** USDC units as text with two decimals, rounded down; a whole amount drops its zeros ("5", "4.25"). */
export function usdcText(units: bigint): string {
  const cents = units / 10_000n;
  const whole = cents / 100n;
  const frac = (cents % 100n).toString().padStart(2, "0").replace(/0+$/, "");
  return frac === "" ? `${whole}` : `${whole}.${frac}`;
}

/** A Unix time as UTC text, the same on the server and in the browser. */
export function utcText(unixSeconds: number): string {
  return new Date(unixSeconds * 1000).toISOString().slice(0, 19).replace("T", " ") + " UTC";
}

/** Stock units as text without trailing zeros. */
function stockText(units: bigint, decimals: number): string {
  const base = 10n ** BigInt(decimals);
  const frac = (units % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  return frac === "" ? `${units / base}` : `${units / base}.${frac}`;
}

/** Stock units as text with at most `places` decimals, rounded up (a need) or down (what is left), without trailing zeros. */
function fewDecimals(units: bigint, decimals: number, round: "up" | "down", places = 4): string {
  const step = 10n ** BigInt(Math.max(0, decimals - places));
  const cut = round === "up" ? ((units + step - 1n) / step) * step : (units / step) * step;
  if (cut === 0n && units > 0n) return `under 0.${"0".repeat(places - 1)}1`;
  return stockText(cut, decimals);
}

/** The button a banner offers. The page decides what each one does. */
export type BannerAction = "turnOnAgain" | "leaveOff" | "offAndOn" | "supplyMore" | "changeStock" | "topUp" | "topUpAllowance";

export type Banner = { text: string; actions: BannerAction[] };

function waitText(wait: Wait | null): string {
  if (wait === null) return "The guard is waiting.";
  const at = utcText(wait.endsAt);
  if (wait.kind === "cooldown") return `The guard repaid debt on your loan. It can act again at ${at}.`;
  if (wait.budgetLeft < wait.minRepay) {
    return `The guard is waiting for the next window. This window's repay budget is used: ${usdcText(wait.budgetLeft)} USDC left, under the ${usdcText(wait.minRepay)} USDC minimum repay. It can act again at ${at}.`;
  }
  return `The guard is waiting. It can repay up to ${usdcText(wait.budgetLeft)} USDC now, and the rest after this window ends at ${at}.`;
}

/** The one banner for a status (ticket 17 wording). "Top up" shows only when the allowance is the cause. */
export function bannerFor(v: GuardView, oneProtectUnits: bigint | null = null): Banner | null {
  const stock = v.rule.stockSymbol;
  switch (v.status.kind) {
    case "on": {
      const decimals = v.holdings.find((h) => h.reserveId === v.rule.stockReserveId)?.decimals ?? 8;
      // Nearly used: the allowance left is under the estimated stock one protect at the trigger sells (an estimate, so the text says "about").
      if (oneProtectUnits !== null && v.allowanceLeft < oneProtectUnits) {
        return {
          text: `Your guard limit is running low: ${fewDecimals(v.allowanceLeft, decimals, "down")} ${stock} left. The next rescue needs about ${fewDecimals(oneProtectUnits, decimals, "up")} ${stock}.`,
          actions: ["topUpAllowance"],
        };
      }
      return null;
    }
    case "off":
      return null;
    case "stopped":
      return { text: "The guard is stopped: its guard limit on Aave is 0. Turn guard on or leave it off.", actions: ["turnOnAgain", "leaveOff"] };
    case "approvalsRemoved": {
      const after = `${defaultAllowance(v.supplied, v.holdings.find((h) => h.reserveId === v.rule.stockReserveId)?.decimals ?? 8)} ${stock}`;
      return {
        text: `The guard cannot act: its Aave permissions were removed. Turn the guard off and on again to restore them. Trigger ${v.rule.trigger} and target ${v.rule.target} stay. Guard limit after: ${after}.`,
        actions: ["offAndOn"],
      };
    }
    case "notEnoughStock":
      return { text: `The guard cannot act: not enough ${stock} left for the next protect. Deposit more ${stock} or choose another guarded stock.`, actions: ["supplyMore", "changeStock"] };
    case "allowanceTooLow": {
      const decimals = v.holdings.find((h) => h.reserveId === v.rule.stockReserveId)?.decimals ?? 8;
      return {
        text: `The guard cannot act: its guard limit (${stockText(v.allowanceLeft, decimals)} ${stock}) is below the smallest sale (${stockText(v.minSlice, decimals)} ${stock}). Raise it so it can act again.`,
        actions: ["topUp"],
      };
    }
    case "waiting":
      return { text: waitText(v.wait), actions: [] };
    case "stockPaused":
      return { text: `Aave paused ${v.status.stock ?? stock}. The guard is waiting.`, actions: [] };
    case "pricesTooOld":
      return {
        text: `The guard is waiting: the price of ${v.status.stock ?? stock} is over 25 hours old, so it waits for a fresh price. On weekends this lasts until the Sunday 20:00 ET reopen.`,
        actions: [],
      };
    case "stuck":
      if (v.cannotAct === "allowance") {
        return { text: "The guard cannot act: the loan is below 1 and the guard limit is too low for this protect. Raise the guard limit.", actions: ["topUp"] };
      }
      if (v.cannotAct === "stock") {
        return { text: `The guard cannot act: the loan is below 1 and the ${stock} deposited limits this protect. Deposit more ${stock}.`, actions: ["supplyMore"] };
      }
      if (v.cannotAct === "cap") {
        return { text: "The guard cannot act: the loan is below 1 and the largest sale per protect is too small. Repay part of the loan to bring it back above 1.", actions: [] };
      }
      if (v.cannotAct === "stockOff") {
        return v.holdings.some((h) => h.reserveId !== v.rule.stockReserveId)
          ? { text: "The guard cannot act: this stock can no longer be guarded. Choose another stock.", actions: ["changeStock"] }
          : { text: "The guard cannot act: this stock can no longer be guarded, and the loan has no other stock to guard.", actions: [] };
      }
      if (v.cannotAct === "stockCapped") {
        const why = "The guard may not act: its limit for this stock is under its smallest normal repay, so it acts only when a repay within that limit is enough.";
        return v.holdings.some((h) => h.reserveId !== v.rule.stockReserveId)
          ? { text: `${why} Choose another stock.`, actions: ["changeStock"] }
          : { text: `${why} The loan has no other stock to guard.`, actions: [] };
      }
      if (v.cannotAct === "waits") {
        return { text: "The guard is waiting: the loan is below 1 and this protect's repay is limited for now. It tries again.", actions: [] };
      }
      return { text: `The guard tried to protect this loan and could not. ${plainRefusal(v.stuckReason ?? "")} It will try again.`, actions: [] };
    default: {
      const _exhaustive: never = v.status.kind;
      return _exhaustive;
    }
  }
}

/** The part of the state that decides what a protect would do. Two views with the same key get the same answer. */
export function stateKey(v: GuardView): string {
  return JSON.stringify([v.hasLoan, v.rule, v.status, v.cannotAct, v.stuckReason, v.protectPreview !== null]);
}

export type Plate = { tone: "under" | "near" | "healthy" | "stopped"; word: string };

const WAD = 10n ** 18n;

/** Trigger and target the plate and the rail compare with: the rule's, or the defaults 1.15 and 1.25 when the guard is off. */
export function ruleThresholds(v: GuardView): { trigger: string; target: string } {
  return v.rule.active ? { trigger: v.rule.trigger, target: v.rule.target } : { trigger: "1.15", target: "1.25" };
}

function wadOf(decimal: string): bigint {
  const [whole = "0", frac = ""] = decimal.split(".");
  return BigInt(whole) * WAD + BigInt(frac.padEnd(18, "0").slice(0, 18));
}

/**
 * The plate beside the health factor: the loan's own state, or the guard problem when one holds. A loan that a liquidation left with no
 * debt shows "Liquidation found", not "Healthy" (as if nothing happened) and not "Liquidated" (the page cannot tell that this liquidation is why there is no debt now).
 */
export function plateFor(v: GuardView, liquidated = false): Plate {
  if (liquidated && v.healthFactorWad === null) return { tone: "stopped", word: "Liquidation found" };
  switch (v.status.kind) {
    case "stopped":
      return { tone: "stopped", word: "Guard stopped" };
    case "stockPaused":
      return { tone: "stopped", word: "Stock paused" };
    case "pricesTooOld":
      return { tone: "stopped", word: "Prices too old" };
    case "approvalsRemoved":
      return { tone: "near", word: "Guard cannot act" };
    case "notEnoughStock":
      return { tone: "near", word: "Not enough stock" };
    case "allowanceTooLow":
      return { tone: "near", word: "Guard limit too low" };
    case "on":
    case "stuck":
    case "waiting":
    case "off": {
      const { trigger, target } = ruleThresholds(v);
      const hf = v.healthFactorWad ?? WAD * 2n;
      if (hf < wadOf(trigger)) return { tone: "under", word: "Under trigger" };
      if (hf < wadOf(target)) return { tone: "near", word: "Near trigger" };
      return { tone: "healthy", word: "Healthy" };
    }
    default: {
      const _exhaustive: never = v.status.kind;
      return _exhaustive;
    }
  }
}

/** Which side of the switch is pressed: "neither" while the rule is on the chain but the guard cannot act until the borrower fixes it. */
/** A stuck loan where the borrower has to act: top up, supply or repay. */
function stuckCannotAct(v: GuardView): boolean {
  return v.cannotAct === "allowance" || v.cannotAct === "stock" || v.cannotAct === "cap" || v.cannotAct === "stockOff" || v.cannotAct === "stockCapped";
}

export type SwitchState = "on" | "off" | "neither";

function switchState(v: GuardView): SwitchState {
  switch (v.status.kind) {
    case "stopped":
      return "off";
    case "approvalsRemoved":
    case "allowanceTooLow":
    case "notEnoughStock":
      return "neither";
    case "stuck":
      return stuckCannotAct(v) ? "neither" : "on";
    case "on":
    case "stockPaused":
    case "pricesTooOld":
    case "waiting":
    case "off":
      return "on";
    default: {
      const _exhaustive: never = v.status.kind;
      return _exhaustive;
    }
  }
}

/** The word beside the guard switch; null only when the guard is off. */
function guardWord(v: GuardView): string | null {
  switch (v.status.kind) {
    case "off":
      return null;
    case "stopped":
      return "Guard stopped";
    case "approvalsRemoved":
    case "allowanceTooLow":
    case "notEnoughStock":
      return "Guard cannot act";
    case "stuck":
      return v.cannotAct === "stockCapped" ? "Guard may not act" : stuckCannotAct(v) ? "Guard cannot act" : v.cannotAct === "waits" ? "Guard waiting" : "Guard on";
    case "stockPaused":
    case "pricesTooOld":
    case "waiting":
      return "Guard waiting";
    case "on":
      return "Guard on";
    default: {
      const _exhaustive: never = v.status.kind;
      return _exhaustive;
    }
  }
}

/** What pressing a side of the switch does. "none" on the On side while the guard cannot act means the button is disabled. */
export type SwitchPress = { kind: "none" } | { kind: "turnOff"; restart: boolean } | { kind: "fix"; action: BannerAction };

function pressSwitch(v: GuardView, side: "on" | "off", banner: Banner | null): SwitchPress {
  const state = switchState(v);
  if (side === "off") return state === "off" ? { kind: "none" } : { kind: "turnOff", restart: false };
  if (state === "on") return { kind: "none" };
  if (v.status.kind === "stopped") return { kind: "fix", action: "topUp" };
  if (v.status.kind === "approvalsRemoved") return { kind: "turnOff", restart: true };
  const action = banner?.actions[0];
  return action ? { kind: "fix", action } : { kind: "none" };
}

/** The turn-off panel's own words. A restore says it takes two steps; Keep guard on shows only while the guard acts. */
export function turnOffPanelText(o: { restart: boolean; canAct: boolean }): { title: string; text: string; note: string; cancel: string } {
  if (o.restart) {
    return {
      title: "Turn the guard off, then on again",
      text: "Step 1 of 2: turn the guard off with one signature and one transaction, then turn it on again.",
      note: "You sign a permission that sets the guard limit to 0. Your Aave permissions stay. After that, the form opens with your trigger and target filled in, so you can turn the guard on again.",
      cancel: "Cancel",
    };
  }
  return {
    title: "Turn guard off",
    text: "Turn guard off: one signature and one transaction.",
    note: "You sign a permission that sets the guard limit to 0. Your Aave permissions stay, because other apps may use them.",
    cancel: o.canAct ? "Keep guard on" : "Cancel",
  };
}



/** Everything the loan page draws about the guard's state, from one place: the switch, its word, the banner, what each side does, the cancel label. */
export type GuardState = {
  /** The last read may be shown as the guard's state now. False after a failed read, and from a transaction until a read that comes after it. */
  known: boolean;
  /** The guard acts, waits or tries again by itself. False where the borrower has to act, the guard is stopped or its state is not known. */
  canAct: boolean;
  sw: SwitchState;
  word: string | null;
  banner: Banner | null;
  on: SwitchPress;
  off: SwitchPress;
  /** On is not a button that does something: the banner says what to do instead. */
  onDisabled: boolean;
  /** The cancel button of the turn-off panel. */
  cancel: string;
  /** What protect would do now may be shown. Never beside a guard that cannot act or whose state is not known. */
  showPlan: boolean;
  /** The word beside the health factor. */
  plate: Plate;
};

/** What the page knows about the loan beyond the read: it lost its debt while the page was open, or a liquidation was found. */
export type LoanFacts = { debtGone?: boolean; liquidated?: boolean };

/** The banner while the guard's state is not known. None for the moment in which a page that just opened makes its first read. `readAt` is when the last good read started (milliseconds). */
function unknownBanner(trust: Exclude<GuardTrust, "now" | "quiet">): Banner | null {
  if (trust === "checking") return null;
  const text =
    trust === "beforeChange"
      ? "The guard's state is not known yet: the last read is from before your transaction. This page is reading it again."
      : "We cannot check your guard right now. This page may be out of date. Try again in a minute.";
  return { text, actions: [] };
}

export function guardState(v: GuardView, oneProtectUnits: bigint | null = null, trust: GuardTrust = "now", readAt = 0, loan: LoanFacts = {}): GuardState {
  if (trust === "quiet") {
    // The last read failed but is not old: show the last good state as it was, with no banner, and let nothing be signed on it (the guard cannot be turned on).
    return { ...guardState(v, oneProtectUnits, "now", readAt, loan), banner: null, canAct: false, onDisabled: true, on: { kind: "none" } };
  }
  if (trust !== "now") {
    return {
      known: false,
      canAct: false,
      sw: "neither",
      word: trust === "checking" ? "Checking the guard" : "Guard state not known",
      banner: unknownBanner(trust),
      on: { kind: "none" },
      off: { kind: "turnOff", restart: false },
      onDisabled: true,
      cancel: turnOffPanelText({ restart: false, canAct: false }).cancel,
      showPlan: false,
      plate: { tone: "stopped", word: trust === "checking" ? "Checking" : "Not current" },
    };
  }
  const banner = bannerFor(v, oneProtectUnits);
  const sw = switchState(v);
  const on = pressSwitch(v, "on", banner);
  return {
    known: true,
    canAct: sw === "on",
    sw,
    word: guardWord(v),
    banner,
    on,
    off: pressSwitch(v, "off", banner),
    onDisabled: sw !== "on" && on.kind === "none",
    cancel: turnOffPanelText({ restart: false, canAct: sw === "on" }).cancel,
    showPlan: sw === "on",
    // The loan lost its debt while the tab was open: the page cannot say why (a repay, or a liquidation), so it never says "Healthy".
    plate: loan.debtGone ? { tone: "stopped", word: "No debt" } : plateFor(v, loan.liquidated),
  };
}

export type FlowKind = "setup" | "topUp" | "changeRule" | "turnOff" | "restart" | "failed" | "unlocked";

/**
 * The line the page shows after a flow. It says only what is true now: a claim about the guard's state ("is on", "is off") is
 * rebuilt from the state, so it never contradicts the switch and never stays after the state changes. Null shows nothing.
 */
export function flowMessage(kind: FlowKind, text: string, gs: GuardState, ruleActive: boolean): string | null {
  const notReadYet = "This page has not read the guard again yet.";
  switch (kind) {
    case "setup":
      if (!gs.known) return ruleActive ? "The transaction went through." : `The transaction went through. ${notReadYet}`;
      if (!ruleActive) return null;
      if (gs.word === "Guard may not act") return "The transaction went through, but the guard may not act. The banner says why.";
      if (gs.sw !== "on") return "The transaction went through, but the guard cannot act yet. The banner says why.";
      return gs.word === "Guard waiting" ? "The guard is on and waiting. The banner says why." : text;
    case "turnOff":
    case "restart":
      if (!gs.known) return ruleActive ? `The turn-off went through. ${notReadYet}` : "The turn-off went through.";
      return ruleActive ? "The turn-off went through, but a later read shows the guard on." : text;
    default:
      return text;
  }
}
