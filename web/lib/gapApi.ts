import { apiRequestPlain } from "./apiClient";

export type DirectionWord = "up" | "down";
export type StockGap = { symbol: string; percent: string; direction: DirectionWord; date: string; historyFrom: string; before: string; after: string };
export type GapResult = { kind: "ok"; gaps: StockGap[] } | { kind: "error"; message: string };

function field(r: Record<string, unknown>, key: string): string {
  const v = r[key];
  if (typeof v !== "string" || v === "") throw new Error("bad server response");
  return v;
}

export function parseGaps(raw: unknown): StockGap[] {
  if (typeof raw !== "object" || raw === null || !Array.isArray((raw as { stocks?: unknown }).stocks)) throw new Error("bad server response");
  return (raw as { stocks: unknown[] }).stocks.map((item) => {
    if (typeof item !== "object" || item === null) throw new Error("bad server response");
    const r = item as Record<string, unknown>;
    const direction = field(r, "direction");
    if (direction !== "up" && direction !== "down") throw new Error("bad server response");
    return { symbol: field(r, "symbol"), percent: field(r, "percent"), direction, date: field(r, "date"), historyFrom: field(r, "historyFrom"), before: field(r, "before"), after: field(r, "after") };
  });
}

/** Reads the worst overnight gap per stock through the Go server. Next server only: the bearer token never reaches the browser. */
export async function fetchGaps(): Promise<GapResult> {
  try {
    const res = await apiRequestPlain("gap");
    if (!res.ok) return { kind: "error", message: "The gap history is not available right now." };
    return { kind: "ok", gaps: parseGaps(await res.json()) };
  } catch {
    return { kind: "error", message: "The gap history is not available right now." };
  }
}
