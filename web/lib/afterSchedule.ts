/**
 * Starts the debounced "health factor after" read for the question on screen, unless the page is sending a write.
 * While a write is being sent the read is not needed (the send does its own fresh read first), and on a fork it can
 * overlap the write's own block (see FORK_FACTS, "A read in flight while a block is applied"). Returns a cancel that
 * stops a read that has not started; a read that already started is the caller's to abort.
 */
export function scheduleAfterRead({ busy, delayMs, run }: { busy: boolean; delayMs: number; run: () => void }): () => void {
  if (busy) return () => {};
  const timer = setTimeout(run, delayMs);
  return () => clearTimeout(timer);
}
