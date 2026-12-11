import { apiRequest } from "./apiClient";

export type Address = `0x${string}` & { readonly __brand: "Address" };

export function isAddress(v: string): v is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(v);
}

/** One Receipt event of the guard, every field of spec 4.4. Amounts are the event's own units (bigint); see receiptView.ts for the text. */
export type Receipt = {
  txHash: string;
  blockNumber: number;
  caller: string;
  /** The health factor after the protect, rounded down to two decimals. */
  healthFactor: string;
  healthFactorBefore: string;
  borrower: string;
  stockReserveId: number;
  stockSymbol: string;
  stockDecimals: number;
  /** USDC units (6 decimals). */
  repay: bigint;
  /** Stock units (stockDecimals). */
  stockWithdrawn: bigint;
  stockSold: bigint;
  stockResupplied: bigint;
  /** USDC units. */
  usdcReceived: bigint;
  /** USDC per whole stock, 18 decimals. */
  oraclePrice: bigint;
  twapPrice: bigint;
  floorPrice: bigint;
  /** USDC units. */
  fee: bigint;
  tip: bigint;
};

/** One liquidation call against the address: a liquidator repaid `debtRepaid` (USDC units, 6 decimals) and took `collateralSeized` (stock units). */
export type Liquidation = {
  txHash: string;
  blockNumber: number;
  liquidator: string;
  stockSymbol: string;
  stockDecimals: number;
  debtRepaid: bigint;
  collateralSeized: bigint;
  /** The premium debt the call restored, in ray (1e27 per USDC unit); null from a server that does not send it. `debtRepaid` does not include it. */
  restoredPremiumRay: bigint | null;
};

export type ProtectCheck = { kind: "wouldSucceed" } | { kind: "wouldRevert"; reason: string };

/**
 * Whether the server has read all past activity (receipts and liquidations). While it is "reading", an empty receipts list or a null liquidation
 * means "not known yet", never "none": the page says it is still reading and never says "No receipts found" or that nothing was liquidated.
 */
export type HistoryState = "complete" | "reading";

export type LoanView =
  | { kind: "noLoan"; address: string; mode: string; history: HistoryState; liquidation: Liquidation | null; protectCheck: ProtectCheck }
  /** No debt, stock still deposited: a loan repaid in full, before the withdraw. */
  | { kind: "noDebt"; address: string; mode: string; history: HistoryState; receipts: Receipt[]; liquidation: Liquidation | null; protectCheck: ProtectCheck }
  | { kind: "loan"; address: string; mode: string; history: HistoryState; healthFactor: string; receipts: Receipt[]; liquidation: Liquidation | null; protectCheck: ProtectCheck };

export type LoanResult = { kind: "ok"; view: LoanView } | { kind: "error"; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function receiptString(v: Record<string, unknown>, key: string): string {
  const value = v[key];
  if (typeof value !== "string") throw new Error("bad receipt in server response");
  return value;
}

function receiptUnits(v: Record<string, unknown>, key: string): bigint {
  const value = receiptString(v, key);
  if (!/^\d+$/.test(value)) throw new Error("bad receipt in server response");
  return BigInt(value);
}

function parseReceipt(v: unknown): Receipt {
  if (!isRecord(v) || typeof v.blockNumber !== "number" || typeof v.stockReserveId !== "number" || typeof v.stockDecimals !== "number") {
    throw new Error("bad receipt in server response");
  }
  return {
    txHash: receiptString(v, "txHash"),
    blockNumber: v.blockNumber,
    caller: receiptString(v, "caller"),
    healthFactor: receiptString(v, "healthFactor"),
    healthFactorBefore: receiptString(v, "healthFactorBefore"),
    borrower: receiptString(v, "borrower"),
    stockReserveId: v.stockReserveId,
    stockSymbol: receiptString(v, "stockSymbol"),
    stockDecimals: v.stockDecimals,
    repay: receiptUnits(v, "repay"),
    stockWithdrawn: receiptUnits(v, "stockWithdrawn"),
    stockSold: receiptUnits(v, "stockSold"),
    stockResupplied: receiptUnits(v, "stockResupplied"),
    usdcReceived: receiptUnits(v, "usdcReceived"),
    oraclePrice: receiptUnits(v, "oraclePrice"),
    twapPrice: receiptUnits(v, "twapPrice"),
    floorPrice: receiptUnits(v, "floorPrice"),
    fee: receiptUnits(v, "fee"),
    tip: receiptUnits(v, "tip"),
  };
}

function parseLiquidation(v: unknown): Liquidation | null {
  if (v === null || v === undefined) return null;
  if (!isRecord(v) || typeof v.blockNumber !== "number" || typeof v.stockDecimals !== "number") throw new Error("bad liquidation in server response");
  return {
    txHash: receiptString(v, "txHash"),
    blockNumber: v.blockNumber,
    liquidator: receiptString(v, "liquidator"),
    stockSymbol: receiptString(v, "stockSymbol"),
    stockDecimals: v.stockDecimals,
    debtRepaid: receiptUnits(v, "debtRepaid"),
    collateralSeized: receiptUnits(v, "collateralSeized"),
    restoredPremiumRay: typeof v.restoredPremiumRay === "string" ? receiptUnits(v, "restoredPremiumRay") : null,
  };
}

function parseProtectCheck(v: unknown): ProtectCheck {
  if (!isRecord(v) || typeof v.wouldSucceed !== "boolean") throw new Error("bad protectCheck in server response");
  if (v.wouldSucceed) return { kind: "wouldSucceed" };
  return { kind: "wouldRevert", reason: typeof v.revertReason === "string" ? v.revertReason : "unknown reason" };
}

/** Parses the server's /api/loan response at the boundary. */
export function parseLoanView(raw: unknown): LoanView {
  if (!isRecord(raw) || typeof raw.address !== "string" || typeof raw.hasLoan !== "boolean") {
    throw new Error("bad server response");
  }
  const protectCheck = parseProtectCheck(raw.protectCheck);
  const liquidation = parseLiquidation(raw.liquidation);
  const mode = typeof raw.mode === "string" ? raw.mode : "";
  // Only the word "complete" counts. An answer without it, or with another word, is still being read.
  const history: HistoryState = raw.history === "complete" ? "complete" : "reading";
  if (!raw.hasLoan && raw.hasCollateral === true && Array.isArray(raw.receipts)) {
    return { kind: "noDebt", address: raw.address, mode, history, receipts: raw.receipts.map(parseReceipt), liquidation, protectCheck };
  }
  if (!raw.hasLoan) return { kind: "noLoan", address: raw.address, mode, history, liquidation, protectCheck };
  if (typeof raw.healthFactor !== "string" || !Array.isArray(raw.receipts)) throw new Error("bad server response");
  return {
    kind: "loan",
    address: raw.address,
    mode,
    history,
    healthFactor: raw.healthFactor,
    receipts: raw.receipts.map(parseReceipt),
    liquidation,
    protectCheck,
  };
}

/** Reads one loan through the server. Runs on the Next server; the browser never sees the API or the RPC. */
export async function fetchLoan(address: Address): Promise<LoanResult> {
  try {
    const res = await apiRequest("loan", address);
    if (res.status === 503) return { kind: "error", message: "Could not load live loan data. Try again in a minute." };
    if (!res.ok) {
      console.error(`loan read failed: status ${res.status}`);
      return { kind: "error", message: "We couldn't load this loan. Try again in a minute." };
    }
    return { kind: "ok", view: parseLoanView(await res.json()) };
  } catch {
    return { kind: "error", message: "The server is not reachable." };
  }
}

/** The guard refuses for a normal wait (cooldown or the window's repay budget): a wait, not a fault. */
export function isWaitRefusal(reason: string): boolean {
  return reason.startsWith("InCooldown(") || reason.startsWith("WindowBudgetUsed(");
}

/**
 * Where the loan page puts the Liquidated panel. A loan a liquidation left with no debt shows it first, above the health card, so it is on
 * the first screen; a loan with debt again keeps it as earlier history under the health card; the no-loan view renders its own.
 */
export function liquidatedPlacement(view: LoanView): "first" | "afterHealth" | "none" {
  if (view.liquidation === null || view.kind === "noLoan") return "none";
  return view.kind === "loan" ? "afterHealth" : "first";
}
