import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ ...router }) }));
// The site's one connection: a wallet the user chose on this site.
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: 8453, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
vi.mock("../useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store: { requestConnect: vi.fn() } }) }));
const { BorrowEntry } = await import("./BorrowEntry");

const ACCOUNT = "0x00000000000000000000000000000000000A0101";
const props = { feePercent: "0.1", tipPercent: "2" };

beforeEach(() => {
  vi.clearAllMocks();
  site.snap = { ...site.snap, ready: true, account: null };
});
afterEach(() => vi.useRealTimers());

describe("/borrow with the site's connection", () => {
  it("goes straight to the connected wallet's borrow page, with a replace, once", async () => {
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(BorrowEntry, props);
    await p.settle();
    p.render();
    await p.settle();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/borrow/${ACCOUNT}`);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("goes nowhere with no connection, or before the connection is known", async () => {
    const p = mount(BorrowEntry, props);
    await p.settle();
    site.snap = { ...site.snap, ready: false, account: ACCOUNT };
    p.render();
    await p.settle();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("shows only Opening the borrow page until the limit, then a plain link to the wallet's borrow page", async () => {
    vi.useFakeTimers();
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(BorrowEntry, props);
    await p.settle();
    vi.advanceTimersByTime(7_900);
    await p.settle();
    const words = () => renderToStaticMarkup(p.tree() as ReactElement);
    expect(words()).toContain("Opening the borrow page");
    expect(words()).not.toContain(`href="/borrow/${ACCOUNT}"`);
    vi.advanceTimersByTime(200);
    await p.settle();
    expect(words()).toMatch(new RegExp(`<a href="/borrow/${ACCOUNT}">Open the borrow page</a>`));
  });
});

describe("/borrow after a disconnect", () => {
  it("jumps again when the same wallet connects again", async () => {
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(BorrowEntry, props);
    await p.settle();
    site.snap = { ...site.snap, account: null };
    p.render();
    await p.settle();
    site.snap = { ...site.snap, account: ACCOUNT };
    p.render();
    await p.settle();
    expect(router.replace).toHaveBeenCalledTimes(2);
    expect(router.replace).toHaveBeenLastCalledWith(`/borrow/${ACCOUNT}`);
  });
});
