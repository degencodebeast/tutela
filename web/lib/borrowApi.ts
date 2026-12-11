import { apiRequest } from "./apiClient";
import { parseAfterBody, type After, type AfterKey } from "./afterGate";
import type { Address } from "./loanApi";

/** The USDC reserve: the only reserve this screen borrows. */
export const USDC_RESERVE_ID = 7;

export type DepositLeg = { reserveId: number; units: bigint };

/** The exact question a borrow read answered: borrow amount, deposit stock and deposit amount. */
export function borrowKey(borrowUnits: bigint, deposit: DepositLeg | null): AfterKey {
  return `borrow:${USDC_RESERVE_ID}:${borrowUnits}:${deposit ? `${deposit.reserveId}:${deposit.units}` : "none"}`;
}

/** The health factor after a borrow (and a deposit), through the page server. "error" for any failure. */
export async function readBorrowAfter(
  address: string,
  borrowUnits: bigint,
  deposit: DepositLeg | null,
  signal?: AbortSignal,
  fetcher: (url: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<After | "error"> {
  try {
    const leg = deposit ? `&depositReserve=${deposit.reserveId}&depositAmount=${deposit.units}` : "";
    const res = await fetcher(`/api/after/${address}?action=borrow&reserve=${USDC_RESERVE_ID}&amount=${borrowUnits}${leg}`, { signal });
    if (!res.ok) return "error";
    return parseAfterBody(await res.json());
  } catch {
    return "error";
  }
}

export type StockReserve = { reserveId: number; symbol: string; decimals: number; underlying: Address };
export type BorrowInfo = { aprPercent: string; stocks: StockReserve[] };
export type BorrowInfoResult = { kind: "ok"; info: BorrowInfo } | { kind: "error"; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseStock(v: unknown): StockReserve {
  if (
    !isRecord(v) ||
    typeof v.reserveId !== "number" ||
    typeof v.symbol !== "string" ||
    typeof v.decimals !== "number" ||
    typeof v.underlying !== "string" ||
    !/^0x[0-9a-fA-F]{40}$/.test(v.underlying)
  ) {
    throw new Error("bad stock in server response");
  }
  return { reserveId: v.reserveId, symbol: v.symbol, decimals: v.decimals, underlying: v.underlying as Address };
}

/** Parses the Go server's /api/borrow response at the boundary. */
export function parseBorrowInfo(raw: unknown): BorrowInfo {
  if (!isRecord(raw) || typeof raw.aprPercent !== "string" || !/^\d+\.\d{2}$/.test(raw.aprPercent) || !Array.isArray(raw.stocks)) {
    throw new Error("bad server response");
  }
  return { aprPercent: raw.aprPercent, stocks: raw.stocks.map(parseStock) };
}

/** Reads Aave's USDC borrow rate and the stocks that can be deposited, through the Go server. Next server only. */
export async function fetchBorrowInfo(address: Address): Promise<BorrowInfoResult> {
  try {
    const res = await apiRequest("borrow", address);
    if (res.status === 503) return { kind: "error", message: "Could not load live loan data. Try again in a minute." };
    if (!res.ok) {
      console.error(`borrow read failed: status ${res.status}`);
      return { kind: "error", message: "We couldn't load the borrow rate. Try again in a minute." };
    }
    return { kind: "ok", info: parseBorrowInfo(await res.json()) };
  } catch {
    return { kind: "error", message: "The server is not reachable." };
  }
}
