import type { SentResult } from "./flows";

/** A sent transaction is looked up every 5 s for two minutes, then once a minute, until its result is known. */
const LOOK_SOON_MS = 5_000;
const LOOK_SOON_TIMES = 24;
const LOOK_EVERY_MS = 60_000;

/** Looks until the result is known, says it once, and stops. Returns the stop. */
export function watchSent(look: () => Promise<SentResult>, onKnown: (result: Exclude<SentResult, "unknown">) => void): () => void {
  let looks = 0;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  const next = () => {
    timer = setTimeout(async () => {
      looks += 1;
      const result = await look();
      if (stopped) return;
      if (result === "unknown") next();
      else onKnown(result);
    }, looks < LOOK_SOON_TIMES ? LOOK_SOON_MS : LOOK_EVERY_MS);
  };
  next();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
