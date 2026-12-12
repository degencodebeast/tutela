import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";
import { peekLoanOpened, takeLoanOpened } from "@/lib/loanOpened";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const router = vi.hoisted(() => ({ refresh: () => {}, push: (_to: string) => {} }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: {}, walletReady: true }), WalletBar: () => null }));
vi.mock("../../loan/[address]/GuardPanel", () => ({ GuardPanel: () => null }));
const sendBorrow = vi.fn();
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on Base. Nothing changed.",
  describeFailure: (e: unknown) => (e as { failure?: unknown }).failure ?? { kind: "failed", text: String(e) },
  sendBorrow: (...a: unknown[]) => sendBorrow(...a),
  sendDeposit: vi.fn(),
  suppliedAssets: vi.fn(async () => 0n),
  tokenBalance: vi.fn(async () => 0n),
}));

const { BorrowPanel } = await import("./BorrowPanel");

const view = { address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", chainId: 8453, holdings: [], healthFactor: null, hasLoan: false, rule: { active: false } } as unknown as GuardView;
const stocks = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" }] as unknown as StockReserve[];

describe("BorrowPanel and the health factor after read", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true })));
    vi.stubGlobal("fetch", fetchMock);
    sendBorrow.mockReset();
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const readsFor = (units: string) => fetchMock.mock.calls.filter(([url]) => String(url).includes(`amount=${units}&`) || String(url).endsWith(`amount=${units}`)).length;

  it("says deposit, not supply, and names this site for the 1.40 stop", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    await panel.settle();
    // With a zero balance and no deposit there is no helper line, and never "Leave this empty" for a deposit of 0.
    expect(() => find(panel.tree(), (p) => (p as Record<string, unknown>)["data-testid"] === "deposit-help")).toThrow();
    const textOf = (n: unknown): string => (Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null && "props" in n ? textOf((n as { props: { children?: unknown } }).props.children) : "");
    const out = textOf(panel.tree());
    expect(out).toContain("Liquidation happens at 1.00. This site won't let you borrow below 1.40.");
    expect(out).toContain("New health factor");
    expect(out).not.toContain("Health factor after");
    expect(out).not.toContain("This page stops");
  });
  it("warns above the button from the after-check answer: blocked under 1.40, little room up to 1.50, the guard's trigger when on", async () => {
    const warningFor = async (after: string, allowed: boolean, v: GuardView = view, only = false) => {
      fetchMock.mockImplementation(async () => new Response(JSON.stringify({ now: "2.00", after, allowed, ...(only ? { stockIsOnlyCollateral: true } : {}) })));
      const panel = mount(BorrowPanel, { view: v, suffix: "0x", stocks, costRows: [] });
      (find(panel.tree(), (p) => p.id === "borrow-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
      await panel.settle();
      vi.advanceTimersByTime(300);
      await panel.settle();
      await panel.settle();
      return find(panel.tree(), (p) => "warning" in p && "testIds" in p).props.warning;
    };
    expect(await warningFor("1.38", false)).toMatchObject({ blocked: true, title: "This amount is too risky" });
    expect(await warningFor("1.45", true)).toMatchObject({ blocked: false, title: "This leaves little room" });
    expect(((await warningFor("1.45", true, { ...view, rule: { active: true, trigger: "1.15" } } as unknown as GuardView)) as { lines: string[] }).lines).toContain("Tutela can step in below 1.15.");
    expect(await warningFor("1.60", true)).toBeNull();
    // The server says the stock is the loan's only collateral: the card names the fall in that stock.
    const only = ((await warningFor("1.45", true, view, true)) as { lines: string[] }).lines.join(" ");
    expect(only).toMatch(/If \S+ falls about 31%, your loan can be liquidated\./);
    expect(((await warningFor("1.45", true)) as { lines: string[] }).lines.join(" ")).not.toContain("falls about");
  });
  it("starts no read while a borrow is being sent, and one fresh read when the send ends", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    const input = (id: string) => find(panel.tree(), (p) => p.id === id).props as { onChange: (e: unknown) => void };
    input("borrow-amount").onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    expect(readsFor("1000000")).toBe(1);

    (find(panel.tree(), (p) => p.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await panel.settle();
    let failSend: (e: Error) => void = () => {};
    sendBorrow.mockReturnValue(new Promise((_, reject) => (failSend = reject)));
    void (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
    expect(sendBorrow).toHaveBeenCalledTimes(1);
    expect(readsFor("1000000")).toBe(2); // the send's own fresh read

    // The user changes the amount while the send is pending: no read for the new amount may start.
    input("borrow-amount").onChange({ target: { value: "2" } });
    await panel.settle();
    vi.advanceTimersByTime(5_000);
    await panel.settle();
    expect(readsFor("2000000")).toBe(0);

    failSend(new Error("rejected"));
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    expect(readsFor("2000000")).toBe(1);
  });

  it("cancels a read that has not started when the panel goes away or a send starts", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    const input = (id: string) => find(panel.tree(), (p) => p.id === id).props as { onChange: (e: unknown) => void };
    input("borrow-amount").onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(100); // the debounced read is pending
    panel.unmount();
    vi.advanceTimersByTime(5_000);
    expect(readsFor("1000000")).toBe(0);
  });

  it("a send that starts while a read is pending cancels it: only the send's own read goes out", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    const input = (id: string) => find(panel.tree(), (p) => p.id === id).props as { onChange: (e: unknown) => void };
    input("borrow-amount").onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    (find(panel.tree(), (p) => p.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await panel.settle();
    input("borrow-amount").onChange({ target: { value: "2" } });
    await panel.settle();
    vi.advanceTimersByTime(100); // a read for 2 is pending
    sendBorrow.mockReturnValue(new Promise(() => {}));
    void (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
    vi.advanceTimersByTime(5_000);
    await panel.settle();
    expect(readsFor("2000000")).toBe(1); // the send's own fresh read, not a second from the cancelled timer
  });

  it("a borrow whose result is not known is not a failure, cannot be sent twice, and is done when its receipt says so", async () => {
    sendBorrow.mockRejectedValue({ failure: { kind: "unknown", text: "", sent: { hash: "0xab", step: "main" } } });
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    (find(panel.tree(), (p) => p.id === "borrow-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    (find(panel.tree(), (p) => p.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await panel.settle();
    const cta = () => find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void>; disabled: boolean };
    const message = () => find(panel.tree(), (p) => p["data-testid"] === "borrow-message").props;
    expect(cta().disabled).toBe(false);
    await cta().onClick();
    await panel.settle();
    const notice = find(panel.tree(), (p) => p.sent !== undefined).props as unknown as { what: string; onKnown: (r: "success" | "failed") => void };
    expect(notice.what).toBe("The borrow");
    expect(() => message()).toThrow();
    expect(cta().disabled).toBe(true);
    notice.onKnown("success");
    await panel.settle();
    expect(message()).toMatchObject({ role: "status", children: "Borrowed 1 USDC." });
  });
  async function borrowOne(panel: ReturnType<typeof mount>) {
    (find(panel.tree(), (p) => p.id === "borrow-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    (find(panel.tree(), (p) => p.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await panel.settle();
    await (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
  }
  it("a confirmed borrow goes on to the loan page (a push, so Back works) and marks this tab for the loan-open card", async () => {
    const push = vi.spyOn(router, "push");
    takeLoanOpened(view.address);
    sendBorrow.mockResolvedValue(undefined);
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    await borrowOne(panel);
    expect(push).toHaveBeenCalledWith(`/loan/${view.address}`);
    expect(peekLoanOpened(view.address)).toBe(true);
    expect(() => find(panel.tree(), (p) => p["data-testid"] === "guard-setup-offer")).toThrow();
    takeLoanOpened(view.address);
    push.mockRestore();
  });
  it("the Borrowed message names the transaction: the short hash and the Basescan link", async () => {
    const hash = `0x${"ab".repeat(30)}cdef`;
    sendBorrow.mockResolvedValue(hash);
    const panel = mount(BorrowPanel, { view: { ...view, mode: "mainnet" } as unknown as GuardView, suffix: "0x", stocks, costRows: [] });
    await borrowOne(panel);
    takeLoanOpened(view.address);
    expect(find(panel.tree(), (p) => p["data-testid"] === "borrow-message").props.children).toBe("Borrowed 1 USDC.");
    const { TxLine } = await import("../../TxLine");
    const line = find(TxLine(find(panel.tree(), (_, t) => t === TxLine).props as never), (p) => p["data-testid"] === "tx-line");
    expect(find(line.props.children, (p) => p.className === "mono").props.children).toBe("0xabab...cdef");
    expect(find(line.props.children, (p) => p["data-testid"] === "tx-basescan").props).toMatchObject({ href: `https://basescan.org/tx/${hash}`, children: "View on Basescan" });
  });
  it("a borrow on a loan that already had debt goes on to the loan page but marks nothing: no loan opened", async () => {
    const push = vi.spyOn(router, "push");
    takeLoanOpened(view.address);
    sendBorrow.mockResolvedValue(undefined);
    const topUp = { ...view, hasLoan: true, debtUnits: 5_000_000n } as unknown as GuardView;
    const panel = mount(BorrowPanel, { view: topUp, suffix: "0x", stocks, costRows: [] });
    await borrowOne(panel);
    expect(push).toHaveBeenCalledWith(`/loan/${view.address}`);
    expect(peekLoanOpened(view.address)).toBe(false);
    push.mockRestore();
  });
  it("a failed borrow stays on the borrow page with its message, and marks nothing", async () => {
    const push = vi.spyOn(router, "push");
    takeLoanOpened(view.address);
    sendBorrow.mockRejectedValue({ failure: { kind: "failed", text: "The wallet said no." } });
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
    await borrowOne(panel);
    expect(push).not.toHaveBeenCalled();
    expect(peekLoanOpened(view.address)).toBe(false);
    expect(find(panel.tree(), (p) => p["data-testid"] === "borrow-message").props).toMatchObject({ role: "alert" });
    push.mockRestore();
  });
  it("the lock outlives the page (a link, then Back)", async () => {
    sendBorrow.mockRejectedValue({ failure: { kind: "unknown", text: "", sent: { hash: "0xab", step: "main" } } });
    const props = { view, suffix: "0x" as const, stocks, costRows: [] };
    const panel = mount(BorrowPanel, props);
    (find(panel.tree(), (p) => p.id === "borrow-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    (find(panel.tree(), (p) => p.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await panel.settle();
    await (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
    panel.unmount();
    const back = mount(BorrowPanel, props);
    await back.settle();
    const notice = () => find(back.tree(), (p) => p.sent !== undefined).props as unknown as { what: string; twice: string; onUnlock: (checked: boolean) => void };
    expect(notice()).toMatchObject({ what: "The borrow", twice: "borrow twice" });
    notice().onUnlock(false);
    await back.settle();
    expect(() => notice()).toThrow();
  });
});
