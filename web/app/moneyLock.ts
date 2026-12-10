"use client";

import type { GuardView } from "@/lib/guardView";
import { didNotMove, isRecord, type ReadAgain } from "@/lib/sentTx";
import { useSendLock, type SendNote } from "./useSendLock";

/** What a repay, a withdrawal or a supply is called, and what to say when it went through. */
export type MoneyAbout = { title: string; done: string; withdrawn: Withdrawn | null };
export type MoneySent = MoneyAbout & SendNote;

/** A withdrawal, and the stock supplied before it (units, as text): the one action here that harms when it runs twice. */
export type Withdrawn = { reserveId: number; amount: string; before: string };

function parseWithdrawn(v: unknown): Withdrawn | null {
  if (!isRecord(v) || typeof v.reserveId !== "number") return null;
  const units = (x: unknown): x is string => typeof x === "string" && /^\d+$/.test(x);
  return units(v.amount) && units(v.before) ? { reserveId: v.reserveId, amount: v.amount, before: v.before } : null;
}

function parseMoney(v: Record<string, unknown>): MoneyAbout | null {
  return typeof v.title === "string" && typeof v.done === "string" ? { title: v.title, done: v.done, withdrawn: parseWithdrawn(v.withdrawn) } : null;
}

type Loan = { chainId: number; address: string };

/** The lock of every form that withdraws: one for the loan, whatever page the form is on. */
export const useWithdrawLock = (loan: Loan) => useSendLock("withdraw-sent", loan, parseMoney);

/** The lock of repay and supply. A withdrawal whose result is not known never locks them: they only lower the risk. */
export const useRepayLock = (loan: Loan) => useSendLock("money-sent", loan, parseMoney);

/** The supply of one stock in a loan; 0 when it is not listed, null when the loan could not be read. */
export function suppliedIn(v: GuardView | null, reserveId: number): bigint | null {
  return v && (v.holdings.find((h) => h.reserveId === reserveId)?.supplied ?? 0n);
}

/** What a new read of the loan (null: it failed) says about a transaction: "unchanged" only for a withdrawal that took nothing. */
export function moneyReadAgain(u: MoneySent, now: GuardView | null): ReadAgain {
  if (now === null) return "failed";
  const w = u.withdrawn;
  const supplied = w && suppliedIn(now, w.reserveId);
  // A withdrawal takes the supply down, so both sides are turned round.
  return w && supplied !== null && didNotMove(-BigInt(w.before), -supplied, BigInt(w.amount)) ? "unchanged" : "read";
}
