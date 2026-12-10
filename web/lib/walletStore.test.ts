import { describe, expect, it } from "vitest";
import { createWalletStore, type KeptStore } from "./walletStore";

const ALICE = "0x00000000000000000000000000000000000a11ce";
const BOB = "0x0000000000000000000000000000000000000b0b";

/** A browser wallet: it shares its account only after a connect, and records every method it is asked. */
function fakeWallet(o: { account?: string; chainId?: number; shared?: boolean; reject?: boolean; revoke?: boolean } = {}) {
  const handlers: Record<string, Array<(...a: unknown[]) => void>> = {};
  const w = {
    account: o.account ?? ALICE,
    chainId: o.chainId ?? 8453,
    shared: o.shared ?? false,
    reject: o.reject ?? false,
    asked: [] as string[],
    /** Holds the next eth_accounts answer until it is called. */
    hold: null as null | Promise<void>,
    emit: (event: string, ...a: unknown[]) => (handlers[event] ?? []).forEach((f) => f(...a)),
    listeners: (event: string) => (handlers[event] ?? []).length,
    provider: {
      request: async ({ method }: { method: string }) => {
        w.asked.push(method);
        switch (method) {
          case "eth_requestAccounts":
            if (w.reject) throw Object.assign(new Error("User rejected the request."), { code: 4001 });
            w.shared = true;
            return [w.account];
          case "eth_accounts":
            if (w.hold) await w.hold;
            return w.shared ? [w.account] : [];
          case "eth_chainId":
            return `0x${w.chainId.toString(16)}`;
          case "wallet_revokePermissions":
            if (!o.revoke) throw Object.assign(new Error("Method not supported"), { code: 4200 });
            w.shared = false;
            return null;
          default:
            throw new Error(`not expected: ${method}`);
        }
      },
      on: (event: string, f: (...a: unknown[]) => void) => void (handlers[event] ??= []).push(f),
      removeListener: (event: string, f: (...a: unknown[]) => void) => void (handlers[event] = (handlers[event] ?? []).filter((g) => g !== f)),
    },
  };
  return w;
}

type Fake = ReturnType<typeof fakeWallet>;

/** A window that answers each request for wallets with an announce from every wallet in `wallets`. */
function fakeWindow(wallets: Array<{ uuid: string; name: string; rdns: string; icon?: string; wallet: Fake }>) {
  const target = new EventTarget();
  const announce = (a: (typeof wallets)[number]) =>
    target.dispatchEvent(new CustomEvent("eip6963:announceProvider", { detail: Object.freeze({ info: { uuid: a.uuid, name: a.name, rdns: a.rdns, icon: a.icon ?? "data:image/svg+xml,<svg/>" }, provider: a.wallet.provider }) }));
  target.addEventListener("eip6963:requestProvider", () => wallets.forEach(announce));
  return { target, announce };
}

function memoryStorage(): KeptStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

const settle = () => new Promise((r) => setTimeout(r, 5));

function start(o: { target: EventTarget; injected?: Fake | null; storage?: KeptStore }) {
  const store = createWalletStore({ target: o.target, injected: () => o.injected?.provider ?? null, storage: o.storage ?? memoryStorage(), settleMs: 1 });
  store.start();
  return store;
}

describe("wallet discovery (EIP-6963)", () => {
  it("lists every announced wallet once, by name, also one that announces late", async () => {
    const a = fakeWallet();
    const b = fakeWallet();
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const store = start({ target: win.target });
    win.announce({ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a });
    win.announce({ uuid: "u2", name: "Wallet B", rdns: "com.b", wallet: b });
    await settle();
    expect(store.getSnapshot().wallets.map((w) => w.info.name)).toEqual(["Wallet A", "Wallet B"]);
  });

  it("keeps an icon only when it is a data image, so a wallet cannot make the page load a remote file", async () => {
    const win = fakeWindow([
      { uuid: "u1", name: "Wallet A", rdns: "com.a", icon: "https://example.invalid/i.png", wallet: fakeWallet() },
      { uuid: "u2", name: "Wallet B", rdns: "com.b", icon: "data:image/png;base64,AAAA", wallet: fakeWallet() },
    ]);
    const store = start({ target: win.target });
    await settle();
    expect(store.getSnapshot().wallets.map((w) => w.info.icon)).toEqual(["", "data:image/png;base64,AAAA"]);
  });

  it("falls back to the one injected wallet when no wallet announces itself", async () => {
    const store = start({ target: new EventTarget(), injected: fakeWallet() });
    await settle();
    expect(store.getSnapshot().wallets.map((w) => w.info.name)).toEqual(["Browser wallet"]);
  });

  it("finds no wallet when there is none", async () => {
    const store = start({ target: new EventTarget(), injected: null });
    await settle();
    expect(store.getSnapshot().wallets).toEqual([]);
  });
});

describe("one connection for the site", () => {
  it("connects the chosen wallet, gives its account and chain, and remembers the choice by its rdns", async () => {
    const a = fakeWallet({ account: ALICE, chainId: 8453 });
    const b = fakeWallet({ account: BOB, chainId: 1 });
    const win = fakeWindow([
      { uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a },
      { uuid: "u2", name: "Wallet B", rdns: "com.b", wallet: b },
    ]);
    const storage = memoryStorage();
    const store = start({ target: win.target, storage });
    await settle();
    await store.connect(store.getSnapshot().wallets[1]!);
    const s = store.getSnapshot();
    expect(s.account?.toLowerCase()).toBe(BOB);
    expect(s.chainId).toBe(1);
    expect(store.provider()).toBe(b.provider);
    expect(a.asked).toEqual([]);
    expect(JSON.parse(storage.get("tutela:wallet")!)).toEqual({ rdns: "com.b" });
  });

  it("says a rejected connect in plain words and stays disconnected", async () => {
    const a = fakeWallet({ reject: true });
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const store = start({ target: win.target });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    expect(store.getSnapshot().account).toBeNull();
    expect(store.getSnapshot().error).toBe("You rejected the connection in your wallet. Nothing changed.");
  });

  it("follows an account change and a network change of the chosen wallet", async () => {
    const a = fakeWallet({ account: ALICE });
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const store = start({ target: win.target });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    a.account = BOB;
    a.chainId = 10;
    a.emit("accountsChanged", [BOB]);
    a.emit("chainChanged", "0xa");
    await settle();
    expect(store.getSnapshot().account?.toLowerCase()).toBe(BOB);
    expect(store.getSnapshot().chainId).toBe(10);
  });

  it("drops the account when the wallet itself stops sharing it (locked), but keeps the choice for the next visit", async () => {
    const a = fakeWallet();
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const storage = memoryStorage();
    const store = start({ target: win.target, storage });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    a.shared = false;
    a.emit("accountsChanged", []);
    await settle();
    expect(store.getSnapshot().account).toBeNull();
    expect(JSON.parse(storage.get("tutela:wallet")!)).toEqual({ rdns: "com.a" });
  });
});

describe("after a reload", () => {
  it("is not ready until it knows whether a wallet is connected, so the header never shows Connect wallet to a connected user", async () => {
    const a = fakeWallet({ shared: true });
    let open!: () => void;
    a.hold = new Promise<void>((r) => (open = r));
    const storage = memoryStorage();
    storage.set("tutela:wallet", JSON.stringify({ rdns: "com.a" }));
    const store = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]).target, storage });
    await settle();
    expect(store.getSnapshot().ready).toBe(false);
    open();
    await settle();
    expect(store.getSnapshot()).toMatchObject({ ready: true, account: expect.any(String) });

    const off = memoryStorage();
    off.set("tutela:wallet", "off");
    const quiet = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: fakeWallet() }]).target, storage: off });
    expect(quiet.getSnapshot().ready).toBe(false);
    await settle();
    expect(quiet.getSnapshot().ready).toBe(true);
  });

  it("connects again, without a prompt, only through the remembered wallet", async () => {
    const a = fakeWallet({ account: ALICE, shared: true });
    const b = fakeWallet({ account: BOB, shared: true });
    const storage = memoryStorage();
    storage.set("tutela:wallet", JSON.stringify({ rdns: "com.b" }));
    const win = fakeWindow([
      { uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a },
      { uuid: "u2", name: "Wallet B", rdns: "com.b", wallet: b },
    ]);
    const store = start({ target: win.target, storage });
    await settle();
    expect(store.getSnapshot().account?.toLowerCase()).toBe(BOB);
    expect(a.asked).toEqual([]);
    expect(b.asked).not.toContain("eth_requestAccounts");
  });

  it("with no remembered choice, reads the account only when there is exactly one wallet", async () => {
    const one = fakeWallet({ shared: true });
    const alone = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: one }]).target });
    await settle();
    expect(alone.getSnapshot().account?.toLowerCase()).toBe(ALICE);

    const a = fakeWallet({ shared: true });
    const b = fakeWallet({ shared: true });
    const two = start({
      target: fakeWindow([
        { uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a },
        { uuid: "u2", name: "Wallet B", rdns: "com.b", wallet: b },
      ]).target,
    });
    await settle();
    expect(two.getSnapshot().account).toBeNull();
    expect([...a.asked, ...b.asked]).toEqual([]);
  });
});

describe("disconnect", () => {
  it("drops the account, asks the wallet to revoke where it can, and holds after a reload with no read of the account", async () => {
    const a = fakeWallet({ revoke: true });
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const storage = memoryStorage();
    const store = start({ target: win.target, storage });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    await store.disconnect();
    expect(store.getSnapshot().account).toBeNull();
    expect(a.asked).toContain("wallet_revokePermissions");

    // The reload: a wallet that still shares the account (one with no revoke) is not asked for it.
    const again = fakeWallet({ shared: true });
    const reloaded = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: again }]).target, storage });
    await settle();
    expect(reloaded.getSnapshot().account).toBeNull();
    expect(again.asked).toEqual([]);
  });

  it("holds when the wallet has no revoke, and ignores the wallet's later account events", async () => {
    const a = fakeWallet({ revoke: false });
    const win = fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]);
    const store = start({ target: win.target });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    await store.disconnect();
    a.emit("accountsChanged", [BOB]);
    a.emit("chainChanged", "0x1");
    await settle();
    expect(store.getSnapshot().account).toBeNull();
    expect(store.getSnapshot().error).toBeNull();
  });

  it("wins over a read of the account that was still on its way", async () => {
    const a = fakeWallet({ shared: true });
    let open!: () => void;
    a.hold = new Promise<void>((r) => (open = r));
    const store = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]).target });
    await settle();
    await store.disconnect();
    open();
    await settle();
    expect(store.getSnapshot().account).toBeNull();
  });

  it("keeps the wallet known for reads, so a sent transaction can still be looked up", async () => {
    const a = fakeWallet();
    const store = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]).target });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    await store.disconnect();
    expect(store.provider()).toBe(a.provider);
  });

  it("connects again only when the user asks", async () => {
    const a = fakeWallet({ account: ALICE });
    const storage = memoryStorage();
    const store = start({ target: fakeWindow([{ uuid: "u1", name: "Wallet A", rdns: "com.a", wallet: a }]).target, storage });
    await settle();
    await store.connect(store.getSnapshot().wallets[0]!);
    await store.disconnect();
    await store.connect(store.getSnapshot().wallets[0]!);
    expect(store.getSnapshot().account?.toLowerCase()).toBe(ALICE);
    expect(JSON.parse(storage.get("tutela:wallet")!)).toEqual({ rdns: "com.a" });
  });
});
