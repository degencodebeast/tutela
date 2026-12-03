import { apiRequest } from "./apiClient";

export type Address = `0x${string}` & { readonly __brand: "Address" };

export function isAddress(v: string): v is Address {
  return /^0x[0-9a-fA-F]{40}$/.test(v);
}

export type Receipt = { txHash: string; blockNumber: number; caller: string; healthFactor: string };

export type ProtectCheck = { kind: "wouldSucceed" } | { kind: "wouldRevert"; reason: string };

export type LoanView =
  | { kind: "noLoan"; address: string; protectCheck: ProtectCheck }
  | { kind: "loan"; address: string; healthFactor: string; receipts: Receipt[]; protectCheck: ProtectCheck };

export type LoanResult = { kind: "ok"; view: LoanView } | { kind: "error"; message: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null;
}

function parseReceipt(v: unknown): Receipt {
  if (
    !isRecord(v) ||
    typeof v.txHash !== "string" ||
    typeof v.blockNumber !== "number" ||
    typeof v.caller !== "string" ||
    typeof v.healthFactor !== "string"
  ) {
    throw new Error("bad receipt in server response");
  }
  return { txHash: v.txHash, blockNumber: v.blockNumber, caller: v.caller, healthFactor: v.healthFactor };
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
  if (!raw.hasLoan) return { kind: "noLoan", address: raw.address, protectCheck };
  if (typeof raw.healthFactor !== "string" || !Array.isArray(raw.receipts)) throw new Error("bad server response");
  return {
    kind: "loan",
    address: raw.address,
    healthFactor: raw.healthFactor,
    receipts: raw.receipts.map(parseReceipt),
    protectCheck,
  };
}

/** Reads one loan through the server. Runs on the Next server; the browser never sees the API or the RPC. */
export async function fetchLoan(address: Address): Promise<LoanResult> {
  try {
    const res = await apiRequest("loan", address);
    if (res.status === 503) return { kind: "error", message: "The chain data is not current right now. Try again in a minute." };
    if (!res.ok) return { kind: "error", message: `The server could not read this loan (status ${res.status}).` };
    return { kind: "ok", view: parseLoanView(await res.json()) };
  } catch {
    return { kind: "error", message: "The server is not reachable." };
  }
}

/** The guard refuses for a normal wait (cooldown or the window's repay budget): a wait, not a fault. */
export function isWaitRefusal(reason: string): boolean {
  return reason.startsWith("InCooldown(") || reason.startsWith("WindowBudgetUsed(");
}
