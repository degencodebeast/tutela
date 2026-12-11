/** Said for a refusal the page has no words for. */
export const REFUSAL_FALLBACK = "Protect cannot run now.";
const FALLBACK = REFUSAL_FALLBACK;
/** An error that only the owner's calls, the sale's callback or a library check can give: it says nothing about protect. */
const REFUSED = "The guard refused this call, so nothing changed.";
const UNDER_ONE = "is too small: right after the stock is withdrawn your loan would be under 1.00, so Aave would refuse and protect cannot run.";
/** What set the repay, by the contract's RepayLimit code (its enum order). */
const REPAY_LIMITS = ["the caller asked for", "the volume budget left in this window allows", "the slice cap allows", "the guard limit allows", "your deposited stock allows"];

/**
 * What a refusal of the guard says in plain words, one entry for every error of the guard's ABI (a test reads the ABI and fails on an
 * error with no entry). An error of setup, a rule change or a top-up says its own sentence; one that only the owner's calls or the sale's
 * callback can give says that the guard refused. None says the name.
 */
export const REFUSAL_WORDS: Record<string, string> = {
  RuleOff: "The guard is off for this loan, so protect cannot run.",
  RuleOn: "The guard is already on for this loan.",
  HealthAboveTrigger: "Your health factor is above your trigger, so protect has nothing to do.",
  InCooldown: "The guard is resting after a recent protect.",
  WindowBudgetUsed: "The guard has used its repay budget for this window.",
  StockOff: "The owner turned off this stock, so protect cannot run for it.",
  RepayBelowMinimum: "The repay would be too small to run.",
  HealthNotRaised: "A protect now would not raise your health factor.",
  HealthStaysUnderOne: `The repay ${UNDER_ONE}`,
  ReservePaused: "Aave paused this stock, so protect cannot run now.",
  FeedTooOld: "The price of this stock is too old, so protect cannot run now.",
  UnknownReserve: "This is not a stock the guard supports.",
  NotAStock: "This is not a stock the guard supports.",
  Oversell: "The sale would go under the minimum sale price, so protect cannot run now.",
  SaleShort: "The sale would raise too little, so protect cannot run now.",
  FeeAtCeiling: "The pool fee for this stock is too high, so protect cannot run now.",
  WrongPool: "The pool for this stock is not the one the guard expects, so protect cannot run.",
  BadTarget: "The target is too close to the trigger or above the highest target the guard accepts, so nothing changed.",
  BadTrigger: "The trigger is outside the range the guard accepts, so nothing changed.",
  NotYourSignature: "The signature is not from the wallet that sends this, so nothing changed. Sign again with the loan's own wallet.",
  SignatureUsed: "This signature was already used, so nothing changed. Start again to sign a new one.",
  WrongPermit: "The signed allowance is not one the guard accepts, so nothing changed. Start again.",
  WrongPositionManagers: "The signed approval is not the one the guard needs, so nothing changed. Start again.",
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
    const code = /\blimit=(\d+)\b/.exec(reason)?.[1];
    const limit = code === undefined ? undefined : REPAY_LIMITS[Number(code)];
    if (limit !== undefined) return `The repay that ${limit} ${UNDER_ONE}`;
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
