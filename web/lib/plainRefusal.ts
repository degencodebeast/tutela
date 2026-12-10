const FALLBACK = "Protect cannot run now.";

/**
 * What a refusal of the guard says in plain words, one entry for every error of the guard's ABI (a test reads the ABI and fails on an
 * error with no entry). An error that only guards setup, owner or callback paths says the fallback: it never reaches a borrower as a name.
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
  HealthStaysUnderOne: "A guard limit keeps the repay too small: after the sale your loan would be under 1.00, so Aave would refuse and protect cannot run.",
  ReservePaused: "Aave paused this stock, so protect cannot run now.",
  FeedTooOld: "The price of this stock is too old, so protect cannot run now.",
  UnknownReserve: "This is not a stock the guard supports.",
  NotAStock: "This is not a stock the guard supports.",
  Oversell: "The sale price would be under the guard's price floor, so protect cannot run now.",
  SaleShort: "The sale would raise too little, so protect cannot run now.",
  FeeAtCeiling: "The pool fee for this stock is too high, so protect cannot run now.",
  WrongPool: "The pool for this stock is not the one the guard expects, so protect cannot run.",
  BadTarget: FALLBACK,
  BadTrigger: FALLBACK,
  FeeNotLowered: FALLBACK,
  MinTipOutOfBounds: FALLBACK,
  NoFeeRecipient: FALLBACK,
  NotMorpho: FALLBACK,
  NotThePool: FALLBACK,
  NotYourSignature: FALLBACK,
  OwnableInvalidOwner: FALLBACK,
  OwnableUnauthorizedAccount: FALLBACK,
  ReentrancyGuardReentrantCall: FALLBACK,
  SafeERC20FailedOperation: FALLBACK,
  SignatureUsed: FALLBACK,
  SliceCapNotLowered: FALLBACK,
  WrongPermit: FALLBACK,
  WrongPositionManagers: FALLBACK,
};

function nameOf(reason: string): string | null {
  return /^([A-Za-z][A-Za-z0-9_]*)\(/.exec(reason)?.[1] ?? null;
}

/** The plain sentence for a refusal text as the server sends it ("Name(arg=value)"). Anything unknown says the fallback. */
export function plainRefusal(reason: string): string {
  const name = nameOf(reason);
  return name !== null && Object.hasOwn(REFUSAL_WORDS, name) ? (REFUSAL_WORDS[name] ?? FALLBACK) : FALLBACK;
}

/** A refusal that cannot be true beside the rule the page shows: it came from a read taken before the rule changed. */
export function contradictsRule(reason: string, ruleActive: boolean): boolean {
  const name = nameOf(reason);
  return (name === "RuleOff" && ruleActive) || (name === "RuleOn" && !ruleActive);
}

/** A message from a wallet or node: when it carries a known guard error name, the plain words (without a final period) replace it. Else it is unchanged. */
export function plainInside(message: string): string {
  for (const name of Object.keys(REFUSAL_WORDS)) {
    if (new RegExp(`\\b${name}\\(`).test(message)) return REFUSAL_WORDS[name] ?? FALLBACK;
  }
  return message;
}
