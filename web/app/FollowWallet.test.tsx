import { beforeEach, describe, expect, it, vi } from "vitest";
import { mount } from "./hookHarness";
import { writeKept } from "@/lib/kept";
import { markLoanOpened, peekLoanOpened } from "@/lib/loanOpened";

vi.mock("react", async (importOriginal) => (await import("./hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ ...router }) }));
const site = vi.hoisted(() => ({ snap: { ready: true, account: null as string | null, chainId: 8453, connecting: false, error: null, setup: true, wallets: [], picking: false } }));
vi.mock("./useSiteWallet", () => ({ useSiteWallet: () => ({ snap: site.snap, store: null }) }));
const { FollowWallet } = await import("./FollowWallet");

const A = "0x00000000000000000000000000000000000000aa";
const B = "0x00000000000000000000000000000000000000Bb";
const C = "0x00000000000000000000000000000000000000cc";

async function start(page: "borrow" | "loan", account: string | null) {
  site.snap = { ...site.snap, ready: true, account };
  const p = mount(FollowWallet, { address: A, page });
  await p.settle();
  return {
    to: async (next: string | null) => {
      site.snap = { ...site.snap, account: next };
      p.render();
      await p.settle();
    },
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  for (const slot of ["guard-sent", "money-sent", "withdraw-sent", "borrow-sent"]) writeKept(`tutela:${slot}:8453:${A}`, null);
});

describe("the borrow page follows the header wallet", () => {
  it("does not move at load, even for another wallet", async () => {
    await start("borrow", B);
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("moves to the new wallet's borrow page when the header wallet changes", async () => {
    const s = await start("borrow", A);
    await s.to(B);
    expect(router.replace).toHaveBeenCalledWith(`/borrow/${B}`);
  });
  it("moves when a wallet connects on the page and it is another one", async () => {
    const s = await start("borrow", null);
    await s.to(B);
    expect(router.replace).toHaveBeenCalledWith(`/borrow/${B}`);
  });
  it("stays when the wallet connects as the page's own", async () => {
    const s = await start("borrow", null);
    await s.to(A.toUpperCase().replace("0X", "0x"));
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("goes back to /borrow on Disconnect", async () => {
    const s = await start("borrow", A);
    await s.to(null);
    expect(router.replace).toHaveBeenCalledWith("/borrow");
  });
  it("stays while a send of this page waits for its result, so its warning stays on the screen", async () => {
    const s = await start("borrow", A);
    writeKept(`tutela:borrow-sent:8453:${A}`, JSON.stringify({ at: 1 }));
    await s.to(B);
    await s.to(null);
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("the loan page follows the header wallet only when it showed that wallet's loan", () => {
  it("moves to the new wallet's loan when the page was the connected wallet's", async () => {
    const s = await start("loan", A);
    await s.to(B);
    expect(router.replace).toHaveBeenCalledWith(`/loan/${B}`);
  });
  it("stays when the page was another wallet's loan", async () => {
    const s = await start("loan", C);
    await s.to(B);
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("stays on Disconnect: anyone may read a loan", async () => {
    const s = await start("loan", A);
    await s.to(null);
    expect(router.replace).not.toHaveBeenCalled();
  });
  it("stays while a send of this loan waits for its result", async () => {
    const s = await start("loan", A);
    writeKept(`tutela:guard-sent:8453:${A}`, JSON.stringify({ at: 1 }));
    await s.to(B);
    expect(router.replace).not.toHaveBeenCalled();
  });
});

describe("a wallet change ends this tab's loan-open mark", () => {
  for (const page of ["loan", "borrow"] as const) {
    it(`on the ${page} page`, async () => {
      const s = await start(page, A);
      markLoanOpened(A);
      await s.to(B);
      expect(peekLoanOpened(A)).toBe(false);
    });
  }
  it("keeps it at load and when the wallet stays the same", async () => {
    markLoanOpened(A);
    const s = await start("loan", A);
    expect(peekLoanOpened(A)).toBe(true);
    await s.to(A);
    expect(peekLoanOpened(A)).toBe(true);
  });
});
