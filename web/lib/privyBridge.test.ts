import { describe, expect, it } from "vitest";
import { privyEvents } from "./privyBridge";
import { createWalletStore, type KeptStore } from "./walletStore";

function memoryStorage(): KeptStore {
  const data = new Map<string, string>();
  return { get: (k) => data.get(k) ?? null, set: (k, v) => void data.set(k, v) };
}

function privy() {
  const store = createWalletStore({ target: new EventTarget(), injected: () => null, storage: memoryStorage(), offered: true, pick: () => {} });
  store.start();
  store.settle();
  const ev = privyEvents(store);
  store.requestConnect();
  ev.modal(true);
  return { store, ev };
}

describe("closing Privy's connect window with no wallet", () => {
  it("by its X (Privy sends generic_connect_wallet_error): Connect is usable again and no error shows", () => {
    const { store, ev } = privy();
    ev.error("generic_connect_wallet_error");
    ev.modal(false);
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: null });
  });

  it("by its backdrop or Escape (Privy sends nothing, the window just closes): Connect is usable again and no error shows", () => {
    const { store, ev } = privy();
    expect(store.getSnapshot().connecting).toBe(true);
    ev.modal(false);
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: null });
  });

  it("an exited flow is a quiet close too", () => {
    const { store, ev } = privy();
    ev.error("exited_auth_flow");
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: null });
  });

  it("any other failure says so in plain words, never with Privy's code", () => {
    const { store, ev } = privy();
    ev.error("unknown_connect_wallet_error");
    const error = store.getSnapshot().error ?? "";
    expect(error).toBe("Could not connect: The wallet did not connect. Try again.");
    expect(error).not.toMatch(/_/);
  });

  it("the window closing after an error keeps that error", () => {
    const { store, ev } = privy();
    ev.error("unknown_connect_wallet_error");
    ev.modal(false);
    expect(store.getSnapshot().error).toMatch(/did not connect/);
  });

  it("a close that is not the end of a connect (no connect asked) changes nothing", () => {
    const store = createWalletStore({ target: new EventTarget(), injected: () => null, storage: memoryStorage(), offered: true, pick: () => {} });
    store.start();
    store.settle();
    const ev = privyEvents(store);
    ev.modal(false);
    expect(store.getSnapshot()).toMatchObject({ connecting: false, error: null });
  });
});
