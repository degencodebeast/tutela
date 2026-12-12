import { renderToStaticMarkup } from "react-dom/server";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { find, mount } from "../../hookHarness";
import { markLoanOpened, peekLoanOpened, takeLoanOpened } from "@/lib/loanOpened";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ refresh: vi.fn(), replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
const { ArrivalWait, LoanOpenedCard } = await import("./LoanOpened");

const A = "0x00000000000000000000000000000000000A0101";
const html = (p: ReturnType<typeof mount>) => renderToStaticMarkup(p.tree() as ReactElement);
const button = (p: ReturnType<typeof mount>, label: string) => find(p.tree(), (q, t) => t === "button" && q.children === label).props as { onClick: () => void };

beforeEach(() => {
  vi.clearAllMocks();
  takeLoanOpened(A);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("the loan-open card", () => {
  it("shows nothing without this tab's mark: a URL alone never makes it claim a loan opened", async () => {
    const p = mount(LoanOpenedCard, { address: A });
    await p.settle();
    expect(p.tree()).toBeNull();
  });
  it("shows once after a confirmed borrow, in a live region, with the heading, the line, the button and Skip for now", async () => {
    markLoanOpened(A);
    const p = mount(LoanOpenedCard, { address: A });
    await p.settle();
    const out = html(p);
    expect(out).toMatch(/<div role="status" aria-live="polite"><h2[^>]*>Your loan is open<\/h2><p[^>]*>Turn on the guard so Tutela can step in before liquidation\.<\/p><\/div>/);
    expect(out).toMatch(/<button[^>]*>Turn on the guard<\/button>/);
    expect(out).toMatch(/<button[^>]*>Skip for now<\/button>/);
    // This arrival only: the mark is used up.
    expect(peekLoanOpened(A)).toBe(false);
    const again = mount(LoanOpenedCard, { address: A });
    await again.settle();
    expect(again.tree()).toBeNull();
  });
  it("Skip for now closes it", async () => {
    markLoanOpened(A);
    const p = mount(LoanOpenedCard, { address: A });
    await p.settle();
    button(p, "Skip for now").onClick();
    await p.settle();
    expect(p.tree()).toBeNull();
  });
  it("Turn on the guard scrolls to the setup form and gives it the focus, with no smooth scroll under reduced motion", async () => {
    const target = { scrollIntoView: vi.fn(), focus: vi.fn() };
    let reduce = false;
    vi.stubGlobal("document", { getElementById: (id: string) => (id === "guard-setup" ? target : null) });
    vi.stubGlobal("window", { matchMedia: () => ({ matches: reduce }) });
    markLoanOpened(A);
    const p = mount(LoanOpenedCard, { address: A });
    await p.settle();
    button(p, "Turn on the guard").onClick();
    expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: "smooth", block: "start" });
    expect(target.focus).toHaveBeenLastCalledWith({ preventScroll: true });
    reduce = true;
    button(p, "Turn on the guard").onClick();
    expect(target.scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });
  });
});

describe("the loan page right after a borrow, on a read that is behind it", () => {
  const noLoan = <p>This wallet has no stock loan on Aave yet.</p>;
  it("without the mark shows what the read says", async () => {
    const p = mount(ArrivalWait, { address: A, children: noLoan });
    await p.settle();
    expect(html(p)).toContain("no stock loan on Aave yet");
  });
  it("with the mark says Opening your loan, reads again, and gives a plain link after 8 s; never no stock loan yet", async () => {
    vi.useFakeTimers();
    markLoanOpened(A);
    const p = mount(ArrivalWait, { address: A, children: noLoan });
    await p.settle();
    expect(html(p)).toContain("Opening your loan");
    expect(html(p)).not.toContain("no stock loan");
    vi.advanceTimersByTime(3_000);
    await p.settle();
    expect(router.refresh).toHaveBeenCalled();
    expect(html(p)).not.toContain(`href="/loan/${A}"`);
    vi.advanceTimersByTime(5_100);
    await p.settle();
    expect(html(p)).toMatch(new RegExp(`<a href="/loan/${A}">Open your loan</a>`));
    expect(html(p)).not.toContain("no stock loan");
  });
});

describe("the arrival wait when it is not active (a loan with debt)", () => {
  // The page keeps ArrivalWait around both a loan with debt and one without, so a refresh that turns one into the other keeps the panels below
  // (and their messages) mounted: only `active` changes.
  it("shows the read and reads nothing again, even with the mark", async () => {
    vi.useFakeTimers();
    markLoanOpened(A);
    const p = mount(ArrivalWait, { address: A, active: false, children: <p>READ</p> });
    await p.settle();
    // An earlier test's wait is never unmounted, and the mark wakes it: only this one's timers count.
    vi.clearAllTimers();
    router.refresh.mockClear();
    expect(html(p)).toContain("READ");
    expect(html(p)).not.toContain("Opening your loan");
    vi.advanceTimersByTime(3_000);
    await p.settle();
    expect(router.refresh).not.toHaveBeenCalled();
    takeLoanOpened(A);
    vi.useRealTimers();
  });
});

describe("the arrival wait and the mark", () => {
  it("shows what the read says as soon as the mark is cleared, for example by a wallet change", async () => {
    markLoanOpened(A);
    const p = mount(ArrivalWait, { address: A, children: <p>READ</p> });
    await p.settle();
    expect(html(p)).toContain("Opening your loan");
    takeLoanOpened(A);
    await p.settle();
    expect(html(p)).toContain("READ");
  });
});
