import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ ...router }) }));
// The site's one connection: a wallet the user chose on this site. A wallet merely allowed in the extension never shows here.
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: 8453, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
vi.mock("../useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store: { requestConnect: vi.fn() } }) }));
const { LoanEntry } = await import("./LoanEntry");

const ACCOUNT = "0x00000000000000000000000000000000000A0094";

beforeEach(() => {
  vi.clearAllMocks();
  site.snap = { ...site.snap, ready: true, account: null };
});

describe("/loan with the site's connection", () => {
  it("goes straight to the connected wallet's loan, with a replace, once", async () => {
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(LoanEntry, {});
    await p.settle();
    p.render();
    await p.settle();
    expect(router.replace).toHaveBeenCalledTimes(1);
    expect(router.replace).toHaveBeenCalledWith(`/loan/${ACCOUNT}`);
    expect(router.push).not.toHaveBeenCalled();
  });

  it("goes nowhere with no connection, or before the connection is known", async () => {
    const p = mount(LoanEntry, {});
    await p.settle();
    site.snap = { ...site.snap, ready: false, account: ACCOUNT };
    p.render();
    await p.settle();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it("goes as soon as the user connects here", async () => {
    const p = mount(LoanEntry, {});
    await p.settle();
    site.snap = { ...site.snap, account: ACCOUNT };
    p.render();
    await p.settle();
    expect(router.replace).toHaveBeenCalledWith(`/loan/${ACCOUNT}`);
  });
});

describe("/loan when the jump is slow", () => {
  afterEach(() => vi.useRealTimers());
  const words = (p: ReturnType<typeof mount>) => renderToStaticMarkup(p.tree() as ReactElement);

  it("shows only Opening your loan until the limit, then a plain link to the wallet's loan", async () => {
    vi.useFakeTimers();
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(LoanEntry, {});
    await p.settle();
    vi.advanceTimersByTime(7_900);
    await p.settle();
    expect(words(p)).toContain("Opening your loan");
    expect(words(p)).not.toContain(`href="/loan/${ACCOUNT}"`);
    vi.advanceTimersByTime(200);
    await p.settle();
    expect(words(p)).toMatch(new RegExp(`<a href="/loan/${ACCOUNT}">Open your loan</a>`));
    expect(words(p)).not.toMatch(/Connect wallet|Connect your wallet/);
  });
});

describe("/loan after a disconnect", () => {
  it("jumps again when the same wallet connects again", async () => {
    site.snap = { ...site.snap, account: ACCOUNT };
    const p = mount(LoanEntry, {});
    await p.settle();
    site.snap = { ...site.snap, account: null };
    p.render();
    await p.settle();
    site.snap = { ...site.snap, account: ACCOUNT };
    p.render();
    await p.settle();
    expect(router.replace).toHaveBeenCalledTimes(2);
    expect(router.replace).toHaveBeenLastCalledWith(`/loan/${ACCOUNT}`);
  });
});
