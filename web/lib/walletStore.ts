import { getAddress, type Address } from "viem";
import { describeFailure, reasonOf, sentence, switchChain, type Eip1193 } from "./flows";

/** What a wallet says about itself in its EIP-6963 announce. `icon` is a data image, or "" when the wallet gave another kind. */
export type WalletInfo = { uuid: string; name: string; icon: string; rdns: string };
export type FoundWallet = { info: WalletInfo; provider: Eip1193 };

/** The site's one wallet connection. `account` is null while no wallet is connected. */
export type WalletSnapshot = {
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
};

/** Where the choice is kept (localStorage in the browser). */
export type KeptStore = { get: (key: string) => string | null; set: (key: string, value: string) => void };

type Env = { target: EventTarget; injected: () => Eip1193 | null; storage: KeptStore; settleMs?: number };

const KEY = "tutela:wallet";
const OFF = "off";
/** The entry for a wallet that does not announce itself: the one on window.ethereum. */
const INJECTED: Omit<WalletInfo, "uuid"> = { name: "Browser wallet", icon: "", rdns: "injected" };

type Events = { on?: (e: string, f: (...a: unknown[]) => void) => void; removeListener?: (e: string, f: (...a: unknown[]) => void) => void };

function isInfo(v: unknown): v is WalletInfo {
  const i = v as Partial<WalletInfo> | null;
  return typeof i === "object" && i !== null && typeof i.uuid === "string" && typeof i.name === "string" && typeof i.rdns === "string";
}

/**
 * The one wallet connection of the site, shared by the header and every flow. It finds wallets with EIP-6963 (and falls back to
 * window.ethereum), connects the one the user chose, and keeps that choice by its rdns. A disconnect is kept too: until the user connects
 * again, no page reads the wallet's account, so a reload stays disconnected.
 */
export function createWalletStore(env: Env) {
  const announced: FoundWallet[] = [];
  let snap: WalletSnapshot = { wallets: [], chosen: null, account: null, chainId: null, connecting: false, error: null, ready: false, picking: false };
  const heard = new Set<() => void>();
  // Each connect and disconnect starts a new turn; an answer from an older turn changes nothing.
  let turn = 0;
  let unlisten = () => {};
  let started = false;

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
    if (announced.length > 0) return [...announced];
    const p = env.injected();
    return p ? [{ info: { uuid: "injected", ...INJECTED }, provider: p }] : [];
  }
  const refreshList = () => set({ wallets: wallets() });

  function onAnnounce(e: Event) {
    const detail = (e as CustomEvent<{ info?: unknown; provider?: unknown }>).detail;
    if (!detail || !isInfo(detail.info) || typeof (detail.provider as Eip1193 | undefined)?.request !== "function") return;
    if (announced.some((w) => w.info.uuid === (detail.info as WalletInfo).uuid)) return;
    const info = detail.info;
    const icon = typeof info.icon === "string" && info.icon.startsWith("data:image/") ? info.icon : "";
    announced.push({ info: { uuid: info.uuid, name: info.name, rdns: info.rdns, icon }, provider: detail.provider as Eip1193 });
    refreshList();
    const k = kept();
    if (k !== null && k !== OFF && k.rdns === info.rdns && snap.account === null && !snap.connecting) void resume(announced[announced.length - 1]!);
  }

  /** Reads the account and chain of `w`, as the wallet shares them now, with no prompt. */
  async function read(w: FoundWallet, t: number) {
    try {
      const accounts = (await w.provider.request({ method: "eth_accounts" })) as unknown;
      if (t !== turn) return;
      const first = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : null;
      if (!first) return set({ account: null, chainId: null });
      const chainId = Number(BigInt((await w.provider.request({ method: "eth_chainId" })) as string));
      if (t !== turn) return;
      set({ account: getAddress(first), chainId });
    } catch {
      if (t === turn) set({ account: null, chainId: null });
    }
  }

  function follow(w: FoundWallet, t: number) {
    unlisten();
    const ev = w.provider as Eip1193 & Events;
    const again = () => {
      if (t === turn) void read(w, t);
    };
    ev.on?.("accountsChanged", again);
    ev.on?.("chainChanged", again);
    unlisten = () => {
      ev.removeListener?.("accountsChanged", again);
      ev.removeListener?.("chainChanged", again);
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

  return {
    getSnapshot: () => snap,
    subscribe(f: () => void) {
      heard.add(f);
      return () => void heard.delete(f);
    },
    /** Starts the search for wallets once, and connects again without a prompt where the user did not disconnect. */
    start() {
      if (started) return;
      started = true;
      env.target.addEventListener("eip6963:announceProvider", onAnnounce);
      env.target.dispatchEvent(new Event("eip6963:requestProvider"));
      refreshList();
      setTimeout(() => {
        refreshList();
        const k = kept();
        if (resuming) return void resuming.then(() => set({ ready: true }));
        if (k === OFF || snap.chosen !== null || snap.connecting) return set({ ready: true });
        const list = snap.wallets;
        const pick = k === null ? (list.length === 1 ? list[0] : undefined) : list.find((w) => w.info.rdns === k.rdns);
        if (!pick) return set({ ready: true });
        void resume(pick).then(() => set({ ready: true }));
      }, env.settleMs ?? 300);
    },
    /** Looks for wallets again: a wallet may turn on after the page loaded. */
    refresh() {
      env.target.dispatchEvent(new Event("eip6963:requestProvider"));
      refreshList();
    },
    /** The connect step from any page: the one wallet's prompt, or the header's list when there are several. */
    requestConnect() {
      this.refresh();
      const list = snap.wallets;
      if (list.length === 1) return void this.connect(list[0]!);
      if (list.length === 0) return set({ error: "No wallet found in this browser. Install a wallet that works with Base, then reload." });
      set({ picking: true, error: null });
    },
    /** The header opened its list. */
    picked() {
      set({ picking: false });
    },
    /** Opens the prompt of `w`. On success it is the site's wallet. */
    async connect(w: FoundWallet) {
      const t = ++turn;
      set({ connecting: true, error: null });
      try {
        const accounts = (await w.provider.request({ method: "eth_requestAccounts" })) as unknown;
        const first = Array.isArray(accounts) && typeof accounts[0] === "string" ? accounts[0] : null;
        if (!first) throw new Error("The wallet gave no account.");
        const chainId = Number(BigInt((await w.provider.request({ method: "eth_chainId" })) as string));
        if (t !== turn) return;
        keep(JSON.stringify({ rdns: w.info.rdns }));
        follow(w, t);
        set({ chosen: w, account: getAddress(first), chainId, connecting: false, ready: true });
      } catch (err) {
        if (t !== turn) return;
        set({ connecting: false, error: describeFailure(err).kind === "rejected" ? "You rejected the connection in your wallet. Nothing changed." : `Could not connect: ${sentence(reasonOf(err))}` });
      }
    },
    /** Ends the connection on this site, and keeps it ended after a reload. A transaction already sent is not touched. */
    async disconnect() {
      turn += 1;
      unlisten();
      unlisten = () => {};
      keep(OFF);
      const w = snap.chosen;
      set({ account: null, chainId: null, connecting: false, error: null, ready: true });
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
    /** The wallet to read through (receipts): the chosen one, the only one that announced itself, or window.ethereum. */
    provider(): Eip1193 | null {
      return snap.chosen?.provider ?? (announced.length === 1 ? announced[0]!.provider : null) ?? env.injected();
    },
  };
}

export type WalletStore = ReturnType<typeof createWalletStore>;

let site: WalletStore | null = null;

/** The site's one store, in the browser. Null on the server. */
export function siteWallet(): WalletStore | null {
  if (typeof window === "undefined") return null;
  if (!site) {
    site = createWalletStore({
      target: typeof window.addEventListener === "function" ? window : new EventTarget(),
      injected: () => (window as { ethereum?: Eip1193 }).ethereum ?? null,
      storage: { get: (k) => window.localStorage.getItem(k), set: (k, v) => window.localStorage.setItem(k, v) },
    });
    site.start();
  }
  return site;
}
