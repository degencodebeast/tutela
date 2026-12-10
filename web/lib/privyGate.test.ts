import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { privyGate } from "./privyGate";
import { createWalletStore, WINDOW_FAILED_TEXT, WINDOW_RELOAD_TEXT, type KeptStore } from "./walletStore";

function memoryStorage(): KeptStore {
  const data = new Map<string, string>();
  return { get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

function setup() {
  const want = vi.fn();
  let store: ReturnType<typeof createWalletStore> | null = null;
  const gate = privyGate(() => store, want, 15_000);
  store = createWalletStore({ target: new EventTarget(), injected: () => null, storage: memoryStorage(), offered: true, pick: gate.pick });
  store.start();
  store.settle();
  return { store, gate, want };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("Connect wallet while Privy loads", () => {
  it("loads Privy, and opens its window once Privy is ready", () => {
    const { store, gate, want } = setup();
    store.requestConnect();
    expect(want).toHaveBeenCalledTimes(1);
    const open = vi.fn();
    gate.loaded(open);
    expect(open).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(20_000);
    expect(store.getSnapshot()).toMatchObject({ connecting: true, error: null });
  });

  it("Privy's code fails to load: the connect step ends at once and asks for a reload, also on every later press", () => {
    const { store, gate } = setup();
    store.requestConnect();
    gate.failedToLoad();
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: WINDOW_RELOAD_TEXT });
    expect(WINDOW_RELOAD_TEXT).toBe("The wallet window did not load. Reload the page and try again.");
    store.requestConnect();
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: WINDOW_RELOAD_TEXT });
  });

  it("Privy never gets ready (wrong app id, servers down): after 15 s the same line, and Connect works again", () => {
    const { store, gate } = setup();
    store.requestConnect();
    vi.advanceTimersByTime(14_999);
    expect(store.getSnapshot().connecting).toBe(true);
    vi.advanceTimersByTime(1);
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: WINDOW_FAILED_TEXT });
    expect(WINDOW_FAILED_TEXT).toBe("The wallet window did not open. Try again.");
    const open = vi.fn();
    gate.loaded(open);
    expect(open).not.toHaveBeenCalled();
    store.requestConnect();
    expect(store.getSnapshot()).toMatchObject({ connecting: true, error: null });
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("a load failure with no connect asked changes nothing", () => {
    const { store, gate } = setup();
    gate.failedToLoad();
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: null });
  });
});
