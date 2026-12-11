import { BUDGET_WINDOW_MINUTES, FULL_COOLDOWN_MINUTES } from "./guardLimits";

/** Said for a refusal the page has no words for. */
export const REFUSAL_FALLBACK = "The guard can't step in right now.";
const FALLBACK = REFUSAL_FALLBACK;
/** An error that only the owner's calls, the sale's callback or a library check can give: it says nothing about a rescue. */
const REFUSED = "The guard refused this, so nothing changed.";
const UNDER_ONE = "The guard can't repay enough to bring this loan back above 1.00.";
/** What the borrower can do, by the contract's RepayLimit code (its enum order): only the guard limit and the deposited stock are theirs. */
const REPAY_LIMIT_FIX: Record<string, string> = { "3": "Raise the guard limit.", "4": "Deposit more stock." };

/**
 * What a refusal of the guard says in plain words, one entry for every error of the guard's ABI (a test reads the ABI and fails on an
 * error with no entry). An error of setup, a settings change or a limit raise says its own sentence; one that only the owner's calls or the
 * sale's callback can give says that the guard refused. None says the name.
 */
export const REFUSAL_WORDS: Record<string, string> = {
  RuleOff: "The guard is off.",
  RuleOn: "The guard is already on.",
  HealthAboveTrigger: "Your loan is above its trigger, so the guard has nothing to do.",
  InCooldown: `The guard waits ${FULL_COOLDOWN_MINUTES} minutes after a rescue reaches its target.`,
  WindowBudgetUsed: `The guard has repaid as much as it can for now. It can try again within about ${BUDGET_WINDOW_MINUTES} minutes.`,
  StockOff: "Tutela's owner has turned off this stock.",
  RepayBelowMinimum: "The amount to repay is too small.",
  HealthNotRaised: "Selling stock now wouldn't help this loan.",
  HealthStaysUnderOne: UNDER_ONE,
  ReservePaused: "Aave has paused this stock.",
  FeedTooOld: "The stock price is too old, so the guard is waiting for a new one.",
  UnknownReserve: "The guard doesn't support this stock.",
  NotAStock: "The guard doesn't support this stock.",
  Oversell: "The sale price is too low.",
  SaleShort: "The sale wouldn't raise enough USDC.",
  FeeAtCeiling: "The trading fee for this stock is too high right now.",
  WrongPool: "This stock's trading pool isn't the one the guard uses.",
  BadTarget: "The target is too close to the trigger or above the highest target the guard accepts, so nothing changed.",
  BadTrigger: "The trigger is outside the range the guard accepts, so nothing changed.",
  NotYourSignature: "A different wallet signed this. Sign again with the wallet that owns the loan.",
  SignatureUsed: "That signature was already used. Start again.",
  WrongPermit: "The guard limit you signed isn't valid. Start again.",
  WrongPositionManagers: "The permission you signed isn't valid. Start again.",
  FeeNotLowered: REFUSED,
  MinTipOutOfBounds: REFUSED,
  NoFeeRecipient: REFUSED,
  NotMorpho: REFUSED,
  NotThePool: REFUSED,
  OwnableInvalidOwner: REFUSED,
  OwnableUnauthorizedAccount: REFUSED,
  ReentrancyGuardReentrantCall: REFUSED,
  SafeERC20FailedOperation: REFUSED,
  SliceCapNotLowered: REFUSED,
};

/** The error name of a refusal text ("Name(arg=value)"), or null. */
export function refusalName(reason: string): string | null {
  return /^([A-Za-z][A-Za-z0-9_]*)\(/.exec(reason)?.[1] ?? null;
}

/** The plain sentence for a refusal text as the server sends it ("Name(arg=value)"). Anything unknown says the fallback. */
export function plainRefusal(reason: string): string {
  const name = refusalName(reason);
  if (name === "HealthStaysUnderOne") {
    const fix = REPAY_LIMIT_FIX[/\blimit=(\d+)\b/.exec(reason)?.[1] ?? ""];
    return fix === undefined ? UNDER_ONE : `${UNDER_ONE} ${fix}`;
  }
  return name !== null && Object.hasOwn(REFUSAL_WORDS, name) ? (REFUSAL_WORDS[name] ?? FALLBACK) : FALLBACK;
}

/** A refusal that cannot be true beside the rule the page shows: it came from a read taken before the rule changed. */
export function contradictsRule(reason: string, ruleActive: boolean): boolean {
  const name = refusalName(reason);
  return (name === "RuleOff" && ruleActive) || (name === "RuleOn" && !ruleActive);
}

/** A message from a wallet or node: when it carries a known guard error name, the plain words (without a final period) replace it. Else it is unchanged. */
export function plainInside(message: string): string {
  for (const name of Object.keys(REFUSAL_WORDS)) {
    if (new RegExp(`\\b${name}\\(`).test(message)) return REFUSAL_WORDS[name] ?? FALLBACK;
  }
  return message;
}
