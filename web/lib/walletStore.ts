import { getAddress, type Address } from "viem";
import { describeFailure, reasonOf, sentence, switchChain, type Eip1193 } from "./flows";

/** What a wallet says about itself. `icon` is a data image (or "" when the wallet gave another kind); `rdns` names the wallet app. */
export type WalletInfo = { uuid: string; name: string; icon: string; rdns: string };
export type FoundWallet = { info: WalletInfo; provider: Eip1193 };

/** The site's one wallet connection. `account` is null while no wallet is connected. */
export type WalletSnapshot = {
  /** The wallets this page found itself (test builds: EIP-6963 and window.ethereum). Empty when the connect step is Privy's. */
  wallets: FoundWallet[];
  /** The wallet the user chose last. It stays after a disconnect, so a sent transaction can still be looked up. */
  chosen: FoundWallet | null;
  account: Address | null;
  chainId: number | null;
  connecting: boolean;
  error: string | null;
  /** False until the page knows whether a wallet is connected (the search for wallets and the first read are over). */
  ready: boolean;
  /** A page asked for the connect step: the header opens its wallet list. */
  picking: boolean;
  /** False when the site's wallet connection is not set up (no Privy app id): no connect step exists. */
  setup: boolean;
};

/** Where the choice is kept (localStorage in the browser). */
export type KeptStore = { get: (key: string) => string | null; set: (key: string, value: string) => void };

type Env = {
  /** Where EIP-6963 announces arrive; a store whose wallets come from Privy gets an EventTarget nobody announces on. */
  target: EventTarget;
  injected: () => Eip1193 | null;
  storage: KeptStore;
  settleMs?: number;
  /** How long the page waits for a remembered wallet to give its account before it shows Connect wallet (default 8 s). */
  resumeMs?: number;
  /** The connect step of another library (Privy's window). Without it the header lists the wallets found here. */
  pick?: () => void;
  /** Runs after the site's own disconnect (Privy's logout). Its failure or a hang never holds the disconnect back. */
  afterDisconnect?: () => unknown;
  /** True when the wallets come from `offer` (Privy): the page is ready only after `settle`. */
  offered?: boolean;
  /** False when no connect step is set up. */
  setup?: boolean;
};

const KEY = "tutela:wallet";
const OFF = "off";
/** The entry for a wallet that does not announce itself: the one on window.ethereum. */
const INJECTED: Omit<WalletInfo, "uuid"> = { name: "Browser wallet", icon: "", rdns: "injected" };
/** A wallet's icon and name are its own words: kept short, and the icon only as a data image of at most this many characters. */
const ICON_MAX = 100_000;
const NAME_MAX = 40;
export const WINDOW_FAILED_TEXT = "The wallet window did not open. Try again.";
export const WINDOW_RELOAD_TEXT = "The wallet window did not load. Reload the page and try again.";
export const NOT_SET_UP_TEXT = "Wallet connection isn't available on this site.";
export const NO_WALLET_TEXT = "No wallet found in this browser. Install a wallet that works with Base, then reload.";
export const REJECTED_TEXT = "You cancelled the connection.";

type Events = { on?: (e: string, f: (...a: unknown[]) => void) => void; removeListener?: (e: string, f: (...a: unknown[]) => void) => void };

/** A wallet's own description, made safe to show: plain short text, and an icon only when it is a small data image. */
export function cleanInfo(v: unknown): WalletInfo | null {
  const i = v as Partial<Record<keyof WalletInfo, unknown>> | null;
  if (typeof i !== "object" || i === null || typeof i.uuid !== "string" || typeof i.name !== "string" || typeof i.rdns !== "string") return null;
  const name = i.name.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, NAME_MAX) || "Wallet";
  const icon = typeof i.icon === "string" && i.icon.startsWith("data:image/") && i.icon.length <= ICON_MAX ? i.icon : "";
  return { uuid: i.uuid, name, rdns: i.rdns, icon };
}

/** The first account of an accountsChanged event or an eth_accounts answer; null when there is none. */
function firstAccount(v: unknown): string | null {
  return Array.isArray(v) && typeof v[0] === "string" ? v[0] : null;
}

/**
 * The one wallet connection of the site, shared by the header and every flow. Wallets come from EIP-6963 announces (and window.ethereum)
 * in test builds, or from Privy (`offer`, `adopt`). It keeps the user's choice by the wallet's rdns, and a disconnect too: until the user
 * connects again, no page reads the wallet's account, so a reload stays disconnected. An account the wallet allowed earlier is never used
 * unless the user chose that wallet on this site.
 */
export function createWalletStore(env: Env) {
  const announced: FoundWallet[] = [];
  const setup = env.setup !== false;
  let snap: WalletSnapshot = { wallets: [], chosen: null, account: null, chainId: null, connecting: false, error: null, ready: false, picking: false, setup };
  const heard = new Set<() => void>();
  // Each connect and disconnect starts a new turn; an answer from an older turn changes nothing.
  let turn = 0;
  let unlisten = () => {};
  let started = false;
  let settled = false;

  const set = (patch: Partial<WalletSnapshot>) => {
    snap = { ...snap, ...patch };
    heard.forEach((f) => f());
  };

  function kept(): { rdns: string } | "off" | null {
    try {
      const text = env.storage.get(KEY);
      if (text === null) return null;
      if (text === OFF) return OFF;
      const v = JSON.parse(text) as { rdns?: unknown };
      return typeof v.rdns === "string" ? { rdns: v.rdns } : null;
    } catch {
      return null;
    }
  }
  const keep = (text: string) => {
    try {
      env.storage.set(KEY, text);
    } catch {
      // A browser that blocks storage forgets the choice at the next reload.
    }
  };

  function wallets(): FoundWallet[] {
    if (announced.length > 0 || env.offered) return [...announced];
    const p = env.injected();
    return p ? [{ info: { uuid: "injected", ...INJECTED }, provider: p }] : [];
  }
  const refreshList = () => set({ wallets: wallets() });

  /** A wallet found (an announce, or Privy's list). The remembered one is read again, with no prompt. */
  function found(info: WalletInfo, provider: Eip1193) {
    const same = announced.findIndex((w) => w.info.uuid === info.uuid);
    if (same >= 0) {
      if (announced[same]!.provider === provider) return;
      announced.splice(same, 1);
    }
    const w = { info, provider };
    announced.push(w);
    refreshList();
    const k = kept();
    if (k !== null && k !== OFF && k.rdns === info.rdns && snap.chosen === null && !snap.connecting) void resume(w);
  }

  function onAnnounce(e: Event) {
    const detail = (e as CustomEvent<{ info?: unknown; provider?: unknown }>).detail;
    const info = cleanInfo(detail?.info);
    const provider = detail?.provider as Eip1193 | undefined;
    if (info && typeof provider?.request === "function") found(info, provider);
  }

  /** Reads the account and chain of `w`, as the wallet shares them now, with no prompt. */
  async function read(w: FoundWallet, t: number) {
    try {
      const first = firstAccount(await w.provider.request({ method: "eth_accounts" }));
      if (t !== turn) return;
      if (!first) return set({ account: null, chainId: null });
      const chainId = Number(BigInt((await w.provider.request({ method: "eth_chainId" })) as string));
      if (t !== turn) return;
      set({ account: getAddress(first), chainId });
    } catch {
      if (t === turn) set({ account: null, chainId: null });
    }
  }

  /** Follows the account and network of `w`. An event that names them is shown at once: a page never acts for the old account. */
  function follow(w: FoundWallet, t: number) {
    unlisten();
    const ev = w.provider as Eip1193 & Events;
    const accounts = (a?: unknown) => {
      if (t !== turn) return;
      if (Array.isArray(a)) {
        const first = firstAccount(a);
        if (!first) return set({ account: null, chainId: null });
        try {
          set({ account: getAddress(first) });
        } catch {
          return set({ account: null, chainId: null });
        }
      }
      void read(w, t);
    };
    const chain = (c?: unknown) => {
      if (t !== turn) return;
      if ((typeof c === "string" && /^0x[0-9a-f]+$/i.test(c)) || typeof c === "number") set({ chainId: Number(c) });
      void read(w, t);
    };
    ev.on?.("accountsChanged", accounts);
    ev.on?.("chainChanged", chain);
    unlisten = () => {
      ev.removeListener?.("accountsChanged", accounts);
      ev.removeListener?.("chainChanged", chain);
    };
  }

  // The read of a remembered wallet, while it runs: the page is ready only after it.
  let resuming: Promise<void> | null = null;
  function resume(w: FoundWallet): Promise<void> {
    const t = ++turn;
    set({ chosen: w });
    follow(w, t);
    resuming = read(w, t);
    return resuming;
  }

  /** The page knows what it will find: the remembered wallet, if it is there, is read; otherwise nothing is connected. */
  /** Ends the check: the page shows what it knows (no account, so Connect wallet), and a late answer still connects. */
  const endWait = () => {
    if (!snap.ready) set({ ready: true });
  };

  function settle() {
    // A second call (the page's own timer) ends a wait that is still open.
    if (settled) return endWait();
    settled = true;
    refreshList();
    // The remembered wallet may be one that never announces itself (window.ethereum).
    const k = kept();
    const back = k !== null && k !== OFF && snap.chosen === null && !snap.connecting ? snap.wallets.find((w) => w.info.rdns === k.rdns) : undefined;
    if (back) void resume(back);
    if (resuming) {
      // A wallet that never answers must not hold the page at "Checking your wallet".
      const limit = setTimeout(endWait, env.resumeMs ?? 8_000);
      return void resuming.then(() => {
        clearTimeout(limit);
        endWait();
      });
    }
    set({ ready: true });
  }

  const failText = (err: unknown) => (describeFailure(err).kind === "rejected" ? REJECTED_TEXT : `Could not connect: ${sentence(reasonOf(err))}`);

  const store = {
    getSnapshot: () => snap,
    subscribe(f: () => void) {
      heard.add(f);
      return () => void heard.delete(f);
    },
    /** Starts the search for wallets once, and reads the remembered wallet again where the user did not disconnect. */
    start() {
      if (started) return;
      started = true;
      env.target.addEventListener("eip6963:announceProvider", onAnnounce);
      env.target.dispatchEvent(new Event("eip6963:requestProvider"));
      refreshList();
      if (!env.offered) setTimeout(settle, env.settleMs ?? 300);
    },
    /** True while a remembered choice waits to be read again (Privy must load for it). */
    remembers(): boolean {
      const k = kept();
      return k !== null && k !== OFF;
    },
    /** Privy's wallets, as it found them. */
    offer(list: Array<{ info: WalletInfo; provider: Eip1193 }>) {
      for (const w of list) found(w.info, w.provider);
    },
    /** Privy's list is complete. */
    settle,
    /** Looks for wallets again: a wallet may turn on after the page loaded. */
    refresh() {
      env.target.dispatchEvent(new Event("eip6963:requestProvider"));
      refreshList();
    },
    /** The connect step from any page: Privy's window, the one wallet's prompt, or the header's list when there are several. */
    requestConnect() {
      if (!setup) return set({ error: NOT_SET_UP_TEXT });
      if (env.pick) {
        set({ error: null, connecting: true });
        return env.pick();
      }
      store.refresh();
      const list = snap.wallets;
      if (list.length === 1) return void store.connect(list[0]!);
      if (list.length === 0) return set({ error: NO_WALLET_TEXT });
      set({ picking: true, error: null });
    },
    /** The header opened its list. */
    picked() {
      set({ picking: false });
    },
    /** Change wallet: the connect step again, or with one wallet that wallet's own account list. */
    async change() {
      if (env.pick || snap.wallets.length !== 1) return store.requestConnect();
      const w = snap.wallets[0]!;
      const t = ++turn;
      set({ connecting: true, error: null });
      try {
        await w.provider.request({ method: "wallet_requestPermissions", params: [{ eth_accounts: {} }] });
      } catch (err) {
        if (t === turn) set({ connecting: false, error: failText(err) });
        if (describeFailure(err).kind === "rejected" || t !== turn) return;
        // A wallet with no account list: its own connect prompt.
        return store.connect(w);
      }
      if (t !== turn) return;
      store.adopt(w);
    },
    /** Opens the prompt of `w`. On success it is the site's wallet. */
    async connect(w: FoundWallet) {
      const t = ++turn;
      set({ connecting: true, error: null });
      try {
        const first = firstAccount(await w.provider.request({ method: "eth_requestAccounts" }));
        if (!first) throw new Error("Your wallet didn't share an account. Try again.");
        const chainId = Number(BigInt((await w.provider.request({ method: "eth_chainId" })) as string));
        if (t !== turn) return;
        keep(JSON.stringify({ rdns: w.info.rdns }));
        follow(w, t);
        set({ chosen: w, account: getAddress(first), chainId, connecting: false, ready: true });
      } catch (err) {
        if (t === turn) set({ connecting: false, error: failText(err) });
      }
    },
    /** A wallet that the user just connected through another library's step (Privy's onSuccess): it is the site's wallet now. */
    adopt(w: FoundWallet) {
      if (!announced.some((a) => a.info.uuid === w.info.uuid)) {
        announced.push(w);
        refreshList();
      }
      keep(JSON.stringify({ rdns: w.info.rdns }));
      const t = ++turn;
      // Another wallet: its account is unknown until read, and the old wallet's account never stands for it.
      const other = snap.chosen?.provider !== w.provider;
      set({ chosen: w, connecting: false, error: null, ready: true, ...(other ? { account: null, chainId: null } : {}) });
      follow(w, t);
      return read(w, t);
    },
    /** The wallet window could not open: Privy never got ready (Connect works again), or its code did not load (`reload`: only a reload helps). */
    windowFailed(reload = false) {
      if (snap.connecting) set({ connecting: false, error: reload ? WINDOW_RELOAD_TEXT : WINDOW_FAILED_TEXT });
    },
    /** The connect step ended with no wallet (closed, or an error). */
    failed(err: unknown | null) {
      set({ connecting: false, error: err === null ? null : failText(err) });
    },
    /** Ends the connection on this site, and keeps it ended after a reload. A transaction already sent is not touched. */
    async disconnect() {
      turn += 1;
      unlisten();
      unlisten = () => {};
      keep(OFF);
      const w = snap.chosen;
      set({ account: null, chainId: null, connecting: false, error: null, ready: true });
      void Promise.resolve()
        .then(() => env.afterDisconnect?.())
        .catch(() => undefined);
      try {
        await w?.provider.request({ method: "wallet_revokePermissions", params: [{ eth_accounts: {} }] });
      } catch {
        // Many wallets have no revoke; the kept "off" holds the disconnect anyway.
      }
    },
    async switchChain(chainId: number) {
      const w = snap.chosen;
      if (!w || snap.account === null) return;
      const t = turn;
      try {
        await switchChain(w.provider, chainId);
        await read(w, t);
      } catch (err) {
        if (t === turn) set({ error: `Could not switch the network: ${sentence(reasonOf(err))}` });
      }
    },
    /** The wallet to read through (receipts): the chosen one, the only one found, or window.ethereum. */
    provider(): Eip1193 | null {
      return snap.chosen?.provider ?? (announced.length === 1 ? announced[0]!.provider : null) ?? env.injected();
    },
  };
  return store;
}

export type WalletStore = ReturnType<typeof createWalletStore>;
