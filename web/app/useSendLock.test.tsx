import type { ReactElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Wallet } from "@/lib/flows";
import { readKept, writeKept } from "@/lib/kept";
import { mount } from "./hookHarness";

vi.mock("react", async (importOriginal) => (await import("./hookHarness")).reactWithRuntime(await importOriginal<object>()));
const { useRepayLock, useWithdrawLock } = await import("./moneyLock");
const { useSendLock } = await import("./useSendLock");

const loan = { chainId: 8453, address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" };
const key = (slot: string) => `tutela:${slot}:${loan.chainId}:${loan.address.toLowerCase()}`;
const about = () => ({ title: "Withdraw", done: "Withdraw done.", withdrawn: null });
const wallet = { provider: { request: async () => null }, account: loan.address, view: {}, suffix: "0x" } as unknown as Wallet;

type Lock = ReturnType<typeof useWithdrawLock>;
/** One form's lock on the screen: a page, or the same page after a reload. */
function screen(use: (l: typeof loan) => Lock = useWithdrawLock) {
  let lock = null as unknown as Lock;
  const Probe = () => {
    lock = use(loan);
    return null as unknown as ReactElement;
  };
  const m = mount(Probe, {});
  return { lock: () => lock, settle: m.settle, unmount: m.unmount };
}

beforeEach(() => {
  for (const slot of ["withdraw-sent", "money-sent", "borrow-sent", "guard-sent"]) writeKept(key(slot), null);
});

describe("a wallet prompt that is open when the page goes away", () => {
  it("does not lock the form that asked, but locks every other form of the same lock at once", async () => {
    const page = screen();
    const other = screen();
    await page.settle();
    const send = page.lock().begin(wallet, about);
    send.wallet.onAsking?.("main");
    await page.settle();
    await other.settle();
    expect(page.lock().unknown).toBeNull();
    expect(other.lock().unknown).toMatchObject({ sent: { hash: null, step: "main" }, title: "Withdraw" });
  });

  it("locks the page that comes back after a reload, with a hash-less note that says the wallet may still send", async () => {
    const page = screen();
    await page.settle();
    page.lock().begin(wallet, about).wallet.onAsking?.("main");
    await page.settle();
    page.unmount();
    const reloaded = screen();
    await reloaded.settle();
    const u = reloaded.lock().unknown;
    expect(u).not.toBeNull();
    expect(u?.sent.hash).toBeNull();
    expect(u?.sent).toMatchObject({ reason: "You left this page while your wallet was waiting." });
  });

  it("gives way to the hash when the wallet answers, and is gone when the wallet refuses", async () => {
    const page = screen();
    const other = screen();
    await page.settle();
    const a = page.lock().begin(wallet, about);
    a.wallet.onAsking?.("main");
    a.wallet.onSent?.({ hash: "0xab", step: "main" });
    await page.settle();
    expect(page.lock().unknown?.sent).toEqual({ hash: "0xab", step: "main" });
    const b = page.lock().begin(wallet, about);
    page.lock().unlock();
    b.wallet.onAsking?.("main");
    b.release();
    await page.settle();
    await other.settle();
    expect(other.lock().unknown).toBeNull();
    expect(readKept(key("withdraw-sent"))).toBeNull();
  });

  it("shows on the form that asked once the user stops waiting", async () => {
    const page = screen();
    await page.settle();
    page.lock().begin(wallet, about).wallet.onAsking?.("main");
    await page.settle();
    page.lock().stop();
    await page.settle();
    expect(page.lock().unknown?.sent).toEqual({ hash: null, reason: "Your wallet didn't answer.", step: "main" });
  });

  it("a send the user stopped before the wallet was asked leaves no new mark", async () => {
    const page = screen();
    await page.settle();
    const send = page.lock().begin(wallet, about);
    page.lock().stop();
    send.wallet.onAsking?.("main");
    await page.settle();
    expect(page.lock().unknown?.sent).toEqual({ hash: null, reason: "Your wallet didn't answer.", step: "main" });
  });

  it("a repay or supply mark can be unlocked at once, as today; it never touches the guard's own lock", async () => {
    const page = screen(useRepayLock);
    await page.settle();
    page.lock().begin(wallet, () => ({ title: "Repay", done: "d", withdrawn: null })).wallet.onAsking?.("main");
    await page.settle();
    page.unmount();
    const reloaded = screen(useRepayLock);
    await reloaded.settle();
    expect(reloaded.lock().unknown).not.toBeNull();
    reloaded.lock().unlock();
    await reloaded.settle();
    expect(reloaded.lock().unknown).toBeNull();
    expect(readKept(key("guard-sent"))).toBeNull();
  });

  it("the borrow lock gets the same mark", async () => {
    const use = (l: typeof loan) => useSendLock("borrow-sent", l, (raw) => (typeof raw.stage === "string" ? { stage: raw.stage } : null)) as unknown as Lock;
    const page = screen(use);
    await page.settle();
    (page.lock() as unknown as { begin: (w: Wallet, a: () => object) => { wallet: Wallet } }).begin(wallet, () => ({ stage: "borrow" })).wallet.onAsking?.("main");
    await page.settle();
    page.unmount();
    const reloaded = screen(use);
    await reloaded.settle();
    expect(reloaded.lock().unknown?.sent.hash).toBeNull();
  });
});
