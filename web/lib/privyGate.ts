import type { WalletStore } from "./walletStore";

/**
 * Connect wallet before Privy is on the page: it asks for Privy (`want`) and opens Privy's window once Privy is ready. If Privy's code
 * fails to load, or Privy is not ready within `waitMs` (a wrong app id, its servers down), the connect step ends with a plain line and
 * Connect works again. It never touches a send or its lock.
 */
export function privyGate(store: () => WalletStore | null, want: () => void, waitMs: number) {
  let open: (() => void) | null = null;
  let pending = false;
  // Privy's code did not load: the page keeps a stand-in until a reload, so every press says so at once.
  let broken = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const stop = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    pending = false;
  };
  const fail = () => {
    if (!pending) return;
    stop();
    store()?.windowFailed(broken);
  };
  return {
    pick() {
      if (open) return open();
      if (broken) return store()?.windowFailed(true);
      stop();
      pending = true;
      timer = setTimeout(fail, waitMs);
      want();
    },
    /** Privy is ready (`o`), or gone (null). */
    loaded(o: (() => void) | null) {
      open = o;
      if (o && pending) {
        stop();
        o();
      }
    },
    failedToLoad() {
      broken = true;
      fail();
    },
  };
}
