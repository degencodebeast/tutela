// Small notes that this browser tab keeps when a page goes away (a link and Back, or a reload), such as a sent transaction whose result is
// not known yet. Nothing secret goes in here. A browser that blocks its storage keeps them in memory, until a reload.

const memory = new Map<string, string>();
const listeners = new Map<string, Set<() => void>>();

export function readKept(key: string): string | null {
  const here = memory.get(key);
  if (here !== undefined) return here;
  try {
    return sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

/** Keeps `text`, or forgets the note when it is null, and tells every page that shows it. */
export function writeKept(key: string, text: string | null): void {
  memory.delete(key);
  try {
    if (text === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, text);
  } catch {
    if (text !== null) memory.set(key, text);
  }
  for (const heard of listeners.get(key) ?? []) heard();
}

export function listenKept(key: string, heard: () => void): () => void {
  const all = listeners.get(key) ?? new Set();
  listeners.set(key, all.add(heard));
  return () => void all.delete(heard);
}

/** The kept notes of sends whose result is not known yet: while one exists for a loan, its page shows the warning. */
const SEND_SLOTS = ["guard-sent", "money-sent", "withdraw-sent", "borrow-sent"];

/** True when a send for this address (on any chain) waits for its result. */
export function sendWaitsFor(address: string): boolean {
  const wanted = (key: string) => {
    const [head, slot, , addr] = key.split(":");
    return head === "tutela" && SEND_SLOTS.includes(slot ?? "") && addr === address.toLowerCase();
  };
  for (const [key] of memory) if (wanted(key)) return true;
  try {
    for (let i = 0; i < sessionStorage.length; i++) {
      const key = sessionStorage.key(i);
      if (key !== null && wanted(key) && sessionStorage.getItem(key) !== null) return true;
    }
  } catch {
    // no storage: the memory above is all there is
  }
  return false;
}
