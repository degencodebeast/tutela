import { listenKept, readKept, writeKept } from "./kept";

// A mark this browser tab keeps when a borrow on /borrow/<wallet> is confirmed: the loan page that comes next shows "Your loan is open"
// once. It lives only in the tab's session storage, never in the URL, so a link cannot make the page claim that a loan opened.

/** How long a mark counts: the loan page arrives in seconds; an old mark says nothing. */
export const OPENED_FOR_MS = 60_000;

const key = (address: string) => `tutela:loan-opened:${address.toLowerCase()}`;

export function markLoanOpened(address: string, now: number = Date.now()): void {
  writeKept(key(address), JSON.stringify({ at: now }));
}

export function peekLoanOpened(address: string, now: number = Date.now()): boolean {
  try {
    const raw: unknown = JSON.parse(readKept(key(address)) ?? "null");
    const at = typeof raw === "object" && raw !== null ? (raw as { at?: unknown }).at : undefined;
    return typeof at === "number" && now >= at && now - at <= OPENED_FOR_MS;
  } catch {
    return false;
  }
}

/** Ends the mark, for example when the wallet changes: the loan page that comes next did not open from this tab's borrow. */
export function clearLoanOpened(address: string): void {
  writeKept(key(address), null);
}

/** Calls `heard` when the mark for `address` is set or removed. */
export function listenLoanOpened(address: string, heard: () => void): () => void {
  return listenKept(key(address), heard);
}

/** True once per mark: it is removed here. */
export function takeLoanOpened(address: string, now: number = Date.now()): boolean {
  const there = peekLoanOpened(address, now);
  writeKept(key(address), null);
  return there;
}
