import { formatHundredths, parseHundredths } from "./ruleInput";

/** The page limit for a borrow or a withdraw, and the top of the little-room band, in hundredths. */
const PAGE_LIMIT = 140;
const LITTLE_ROOM_TO = 150;
const LIQUIDATION = 100;

export const TOO_RISKY_TITLE = "This amount is too risky";
export const LITTLE_ROOM_TITLE = "This leaves little room";
export const LIQUIDATED_RIGHT_AWAY = "Your loan could be liquidated right away.";
export const PRICE_FALL_RISK = "A price fall could put your loan at risk.";
const DO_INSTEAD = { borrow: "Borrow less or deposit more.", withdraw: "Withdraw less." } as const;

export type RiskWarning = { blocked: boolean; title: string; lines: string[] };

/**
 * The warning above the Borrow and Withdraw buttons, from the health factor after that the existing after-check gives (cut to two
 * decimals by the server, never rounded up). Under 1.40 the action is blocked; from 1.40 to 1.50 it leaves little room; above 1.50,
 * while the number loads, or with no debt after, there is no warning.
 */
export function riskWarning(o: {
  after: string | null;
  action: "borrow" | "withdraw";
  stockSymbol: string;
  /** The stock is the loan's only collateral: then the health factor moves with its price, and the fall to liquidation is known. */
  stockIsOnlyCollateral: boolean;
  /** The guard's trigger while the guard is on; null otherwise. */
  guardTrigger: string | null;
}): RiskWarning | null {
  const hf = o.after === null ? null : parseHundredths(o.after);
  if (hf === null || hf > LITTLE_ROOM_TO) return null;
  const fallTo = `Your health factor would fall to ${formatHundredths(hf)}.`;
  if (hf < PAGE_LIMIT) {
    const why = hf <= LIQUIDATION ? LIQUIDATED_RIGHT_AWAY : `${fallTo} This site stops at 1.40 to keep you further from liquidation.`;
    return { blocked: true, title: TOO_RISKY_TITLE, lines: [why, DO_INSTEAD[o.action]] };
  }
  // 1 - 1/hf in whole percent, cut: exact integer math on hundredths.
  const fall = Math.floor((100 * (hf - LIQUIDATION)) / hf);
  const risk = o.stockIsOnlyCollateral ? `If ${o.stockSymbol} falls about ${fall}%, your loan can be liquidated.` : PRICE_FALL_RISK;
  const lines = [`${fallTo} ${risk}`];
  if (o.guardTrigger !== null) lines.push(`Tutela can step in below ${o.guardTrigger}.`);
  return { blocked: false, title: LITTLE_ROOM_TITLE, lines };
}
