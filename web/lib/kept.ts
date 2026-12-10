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
