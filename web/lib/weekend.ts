import { groupThousands } from "./health";

// Pure pieces of the weekend line: parsing the server's answer and the words on the page. No secrets, no fetch.

/** The two labels, exactly the spec's words (spec 4.7). */
export const WEEKEND_LABELS = ["estimate from perps, not a stock trade", "the perp price lags on large moves"] as const;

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
  | { kind: "paused"; healthFactor: string; healthFactorAtEstimate: string | null; stocks: WeekendStock[] };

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
  };
}

/** The estimate cell: "$173.70 (−3.5%)", or the spec's words when the stock has none. */
export function estimateText(s: WeekendStock): string {
  if (s.estimatePriceUsd === null || s.changePercent === null) return "no weekend estimate for this stock";
  const change = s.changePercent.startsWith("-") ? `−${s.changePercent.slice(1)}` : `+${s.changePercent}`;
  return "$" + groupThousands(s.estimatePriceUsd) + ` (${change}%)`;
}

/** The age text of an estimate: "updated 3 min ago", or "updated under 1 min ago" for the first minute. */
export function ageText(ageSeconds: number): string {
  const minutes = Math.floor(ageSeconds / 60);
  return minutes < 1 ? "updated under 1 min ago" : `updated ${minutes} min ago`;
}

/** Symbols of the stocks the loan holds that have no estimate: their Aave price stays in the health factor at the estimate. */
export function heldWithoutEstimate(stocks: WeekendStock[]): string[] {
  return stocks.filter((s) => s.held && s.estimatePriceUsd === null).map((s) => s.symbol);
}
