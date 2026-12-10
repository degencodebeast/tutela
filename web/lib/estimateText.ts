import { formatHundredths, parseAllowance } from "./ruleInput";

/** What the page shows for the setup estimate. */
export type EstimateState =
  | { kind: "reading" }
  | { kind: "error" }
  | { kind: "none"; reason: string }
  | { kind: "ok"; symbol: string; priceAtTrigger: string; repayUsdc: string; stockSold: string; healthFactorAfter: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

/** Reads the page server's /api/estimate answer. "error" for a body of the wrong shape. */
export function parseEstimateBody(body: unknown): EstimateState {
  if (!isRecord(body) || typeof body.stockSymbol !== "string") return { kind: "error" };
  if (typeof body.reason === "string" && body.reason !== "") return { kind: "none", reason: body.reason };
  const { priceAtTrigger, repayUsdc, stockSold, healthFactorAfter } = body;
  if (typeof priceAtTrigger !== "string" || typeof repayUsdc !== "string" || typeof stockSold !== "string" || typeof healthFactorAfter !== "string") {
    return { kind: "error" };
  }
  return { kind: "ok", symbol: body.stockSymbol, priceAtTrigger, repayUsdc, stockSold, healthFactorAfter };
}

/** A health factor in hundredths as the 18-decimal integer the server reads. */
export function estimateWad(hundredths: number): string {
  return `${BigInt(hundredths) * 10n ** 16n}`;
}

/** A decimal text without trailing zeros, with at least two decimals. */
function trimmed(decimal: string): string {
  const [whole = "0", fraction = ""] = decimal.split(".");
  return `${whole}.${fraction.replace(/0+$/, "").padEnd(2, "0")}`;
}

/** The estimate sentence of spec 4.7, always labelled as an estimate. */
export function estimateSentence(state: EstimateState, triggerHundredths: number): string {
  switch (state.kind) {
    case "reading":
      return "Reading the estimate.";
    case "error":
      return "The estimate could not be read right now. Your limit above still holds.";
    case "none":
      return `No estimate: ${state.reason}.`;
    case "ok":
      return `Estimate: if your loan falls to ${formatHundredths(triggerHundredths)}, the guard sells up to ${trimmed(state.stockSold)} ${state.symbol} and returns you to about ${state.healthFactorAfter}. Aave's health math and a pool quote give this estimate; the real protect reads live prices.`;
    default: {
      const _exhaustive: never = state;
      return _exhaustive;
    }
  }
}

/** The question the estimate answers. The allowance is part of it: the guard caps the repay by it. */
export function estimateKey(reserveId: number, trigger: number, target: number, allowance: bigint | null): string {
  return `${reserveId}:${trigger}:${target}:${allowance === null ? "none" : allowance}`;
}

/** The page server route for one estimate. The allowance (token units) is sent only when a valid one is typed. */
export function estimatePath(address: string, reserveId: number, trigger: number, target: number, allowance: bigint | null): string {
  const base = `/api/estimate/${address}?reserve=${reserveId}&trigger=${estimateWad(trigger)}&target=${estimateWad(target)}`;
  return allowance === null ? base : `${base}&allowance=${allowance}`;
}

/** The estimated stock one protect sells, in token units; null when the estimate has no figure or the figure has more decimals than the token. */
export function protectNeedUnits(state: EstimateState, decimals: number): bigint | null {
  return state.kind === "ok" ? parseAllowance(state.stockSold, decimals) : null;
}
