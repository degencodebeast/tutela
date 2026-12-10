import { groupThousands } from "./health";
import { etText } from "./weekendWarning";

// Pure pieces of the weekend line: parsing the server's answer and the words on the page. No secrets, no fetch.

/** The two labels, exactly the spec's words (spec 4.7). */
export const WEEKEND_LABELS = ["Estimate from stock futures, not a stock trade.", "Futures prices lag during large moves."] as const;

export type WeekendSource = "perp" | "chainlink" | "none";

export type WeekendStock = {
  symbol: string;
  aavePriceUsd: string;
  estimatePriceUsd: string | null;
  source: WeekendSource;
  changePercent: string | null;
  /** The loan holds this stock. */
  held: boolean;
  /** Age of the estimate in seconds, null when there is none. */
  ageSeconds: number | null;
};

export type WeekendView =
  | { kind: "none" }
  | { kind: "live" }
  | { kind: "noCalendar" }
  | { kind: "paused"; healthFactor: string; healthFactorAtEstimate: string | null; stocks: WeekendStock[]; guard: WeekendGuard | null };

/** Whether the guard can still act while the feeds are paused: the oldest feed is at most 25 h old. Times are RFC 3339. */
export type WeekendGuard = { canAct: boolean; stopsAt: string; resumesAt: string | null };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function str(v: Record<string, unknown>, key: string): string {
  const value = v[key];
  if (typeof value !== "string") throw new Error(`bad server response: ${key}`);
  return value;
}

function strOrNull(v: Record<string, unknown>, key: string): string | null {
  const value = v[key];
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error(`bad server response: ${key}`);
  return value;
}

function ageOrNull(v: Record<string, unknown>): number | null {
  const value = v.ageSeconds;
  if (value === null || value === undefined) return null;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw new Error("bad server response: ageSeconds");
  return value;
}

function parseStock(v: unknown): WeekendStock {
  if (!isRecord(v)) throw new Error("bad server response: stock");
  const source = str(v, "source");
  if (source !== "perp" && source !== "chainlink" && source !== "none") throw new Error("bad server response: source");
  return {
    symbol: str(v, "symbol"),
    aavePriceUsd: str(v, "aavePriceUsd"),
    estimatePriceUsd: strOrNull(v, "estimatePriceUsd"),
    source,
    changePercent: strOrNull(v, "changePercent"),
    held: v.held === true,
    ageSeconds: ageOrNull(v),
  };
}

function parseGuard(raw: Record<string, unknown>): WeekendGuard | null {
  if (raw.guardCanAct === null || raw.guardCanAct === undefined) return null;
  if (typeof raw.guardCanAct !== "boolean") throw new Error("bad server response: guardCanAct");
  return { canAct: raw.guardCanAct, stopsAt: str(raw, "guardStopsAt"), resumesAt: strOrNull(raw, "pauseEnd") };
}

/**
 * The guard line under the paused line. The server knows only the age of the prices, not the rule, the allowance or
 * the stock's reserve state, so the fresh state says what the prices allow and names what else the guard needs.
 */
export function guardLine(g: WeekendGuard): string {
  if (g.canAct) return `Aave's prices are fresh enough for the guard until ${etText(g.stopsAt)}, when the oldest price is 25 hours old.`;
  return g.resumesAt === null ? "The guard cannot act now." : `The guard cannot act until ${etText(g.resumesAt)}.`;
}

/** Parses the server's /api/weekend response at the boundary. */
export function parseWeekendView(raw: unknown): WeekendView {
  if (!isRecord(raw) || typeof raw.hasLoan !== "boolean") throw new Error("bad server response");
  const state = str(raw, "state");
  if (state === "live") return { kind: "live" };
  if (state === "no-calendar") return { kind: "noCalendar" };
  if (state !== "paused") throw new Error("bad server response: state");
  if (!raw.hasLoan) return { kind: "none" };
  if (!Array.isArray(raw.stocks)) throw new Error("bad server response: stocks");
  return {
    kind: "paused",
    healthFactor: str(raw, "healthFactor"),
    healthFactorAtEstimate: strOrNull(raw, "healthFactorAtEstimate"),
    stocks: raw.stocks.map(parseStock),
    guard: parseGuard(raw),
  };
}

/** The estimate cell: "$173.70 (−3.5%)", or the spec's words when the stock has none. */
export function estimateText(s: WeekendStock): string {
  if (s.estimatePriceUsd === null || s.changePercent === null) return "no weekend estimate for this stock";
  const change = s.changePercent.startsWith("-") ? `−${s.changePercent.slice(1)}` : `+${s.changePercent}`;
  return "$" + groupThousands(s.estimatePriceUsd) + ` (${change}%)`;
}

/** The source line of a row that has no perp trade and shows the Chainlink 24/7 feed instead. */
export const FALLBACK_SOURCE = "Aave's price, no weekend trade";

/** Above this many minutes an age shows in hours. */
const HOURS_ABOVE_MINUTES = 120;

/** The age text of an estimate: "updated under 1 min ago", "updated 3 min ago" up to 120 min, "updated 17 h ago" above. */
export function ageText(ageSeconds: number): string {
  const minutes = Math.floor(ageSeconds / 60);
  if (minutes < 1) return "updated under 1 min ago";
  if (minutes > HOURS_ABOVE_MINUTES) return `updated ${Math.floor(minutes / 60)} h ago`;
  return `updated ${minutes} min ago`;
}

/** Symbols of the stocks the loan holds that have no estimate: their Aave price stays in the health factor at the estimate. */
export function heldWithoutEstimate(stocks: WeekendStock[]): string[] {
  return stocks.filter((s) => s.held && s.estimatePriceUsd === null).map((s) => s.symbol);
}
