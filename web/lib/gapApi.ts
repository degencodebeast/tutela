import { apiRequestPlain } from "./apiClient";

export type DirectionWord = "up" | "down";
export type StockGap = { symbol: string; percent: string; direction: DirectionWord; date: string; historyFrom: string; before: string; after: string };
export type GapData = { window: string; gaps: StockGap[] };
/** Said when the past price moves could not be loaded. */
export const GAP_ERROR_TEXT = "We couldn't load past price moves.";
export type GapResult = { kind: "ok"; data: GapData } | { kind: "error"; message: string };

function field(r: Record<string, unknown>, key: string): string {
  const v = r[key];
  if (typeof v !== "string" || v === "") throw new Error("bad server response");
  return v;
}

export function parseGaps(raw: unknown): GapData {
  if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { stocks?: unknown }).stocks)) throw new Error("bad server response");
  const gaps = (raw as { stocks: unknown[] }).stocks.map((item): StockGap => {
    if (typeof item !== "object" || item === null) throw new Error("bad server response");
    const r = item as Record<string, unknown>;
    const direction = field(r, "direction");
    if (direction !== "up" && direction !== "down") throw new Error("bad server response");
    return { symbol: field(r, "symbol"), percent: field(r, "percent"), direction, date: field(r, "date"), historyFrom: field(r, "historyFrom"), before: field(r, "before"), after: field(r, "after") };
  });
  return { window: field(raw as Record<string, unknown>, "window"), gaps };
}

/** Reads the worst overnight gap per stock through the Go server. Next server only: the bearer token never reaches the browser. */
export async function fetchGaps(): Promise<GapResult> {
  try {
    const res = await apiRequestPlain("gap");
    if (!res.ok) return { kind: "error", message: GAP_ERROR_TEXT };
    return { kind: "ok", data: parseGaps(await res.json()) };
  } catch {
    return { kind: "error", message: GAP_ERROR_TEXT };
  }
}
