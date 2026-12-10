import type { Eip1193 } from "./flows";
import { walletDriver } from "./walletDriver";
import { createWalletStore, type WalletStore } from "./walletStore";

/** The build's wallet connection: Privy, the test wallets (fork test builds), or none (no Privy app id). */
export const DRIVER = walletDriver({ testWallet: process.env.TUTELA_TEST_WALLET, appId: process.env.NEXT_PUBLIC_PRIVY_APP_ID });

/** How long the page waits for Privy to read a remembered wallet before it shows Connect wallet. */
const PRIVY_WAIT_MS = 8_000;

let site: WalletStore | null = null;
// Privy loads only when it is needed: the user asks to connect, or a remembered wallet must be read again.
let privyWanted = false;
const wantHeard = new Set<() => void>();
let privyOpen: (() => void) | null = null;
let privyLogout: (() => Promise<void>) | null = null;
let openWhenReady = false;

function wantPrivy() {
  if (privyWanted) return;
  privyWanted = true;
  wantHeard.forEach((f) => f());
}

/** For WalletRoot: whether Privy must be on the page now. */
export const privyNeeded = {
  get: () => privyWanted,
  subscribe(f: () => void) {
    wantHeard.add(f);
    return () => void wantHeard.delete(f);
  },
};

/** Privy is on the page: `open` shows its connect window. A connect asked for while it loaded opens now. */
export function privyLoaded(open: (() => void) | null, logout: (() => Promise<void>) | null = null) {
  privyOpen = open;
  privyLogout = logout;
  if (open && openWhenReady) {
    openWhenReady = false;
    open();
  }
}

function pick() {
  if (privyOpen) return privyOpen();
  openWhenReady = true;
  wantPrivy();
}

/** The site's one store, in the browser. Null on the server. */
export function siteWallet(): WalletStore | null {
  if (typeof window === "undefined") return null;
  if (site) return site;
  const storage = { get: (k: string) => window.localStorage.getItem(k), set: (k: string, v: string) => window.localStorage.setItem(k, v) };
  if (DRIVER.kind === "test") {
    site = createWalletStore({
      target: typeof window.addEventListener === "function" ? window : new EventTarget(),
      injected: () => (window as { ethereum?: Eip1193 }).ethereum ?? null,
      storage,
    });
    site.start();
    return site;
  }
  // Privy finds the wallets; the page never reads window.ethereum itself.
  site = createWalletStore({ target: new EventTarget(), injected: () => null, storage, offered: true, setup: DRIVER.kind === "privy", pick, afterDisconnect: () => privyLogout?.() });
  site.start();
  if (DRIVER.kind === "privy" && site.remembers()) {
    wantPrivy();
    const s = site;
    setTimeout(() => s.settle(), PRIVY_WAIT_MS);
  } else site.settle();
  return site;
}
