import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const sendRepay = vi.fn();
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on the chain. Nothing changed.",
  describeFailure: (e: unknown) => (e as { failure?: unknown }).failure ?? { kind: "failed", text: String(e) },
  sendRepay: (...a: unknown[]) => sendRepay(...a),
  sendSupply: vi.fn(),
  sendWithdraw: vi.fn(),
  usdcBalance: vi.fn(async () => 10n ** 12n),
}));

const { MoneyPanel } = await import("./MoneyPanel");

const view = { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", chainId: 8453, holdings: [], rule: { active: false }, debtUnits: 0n, healthFactor: null } as unknown as GuardView;

describe("MoneyPanel and the health factor after read", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "1.30", after: "1.50", allowed: true })));
    vi.stubGlobal("fetch", fetchMock);
    sendRepay.mockReset();
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const readsFor = (units: string) => fetchMock.mock.calls.filter(([url]) => String(url).endsWith(`amount=${units}`)).length;

  it("starts no read while a repay is being sent, and one fresh read when the send ends", async () => {
    const panel = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    const amount = () => find(panel.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void };
    amount().onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    expect(readsFor("1000000")).toBe(1);

    let failSend: (e: Error) => void = () => {};
    sendRepay.mockReturnValue(new Promise((_, reject) => (failSend = reject)));
    void (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
    expect(sendRepay).toHaveBeenCalledTimes(1);
    expect(readsFor("1000000")).toBe(2); // the send's own fresh read

    // The user changes the amount while the send is pending: no read for the new amount may start.
    amount().onChange({ target: { value: "2" } });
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
    const panel = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    const amount = () => find(panel.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void };
    amount().onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    amount().onChange({ target: { value: "2" } });
    await panel.settle();
    vi.advanceTimersByTime(100); // a read for 2 is pending
    sendRepay.mockReturnValue(new Promise(() => {}));
    void (find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await panel.settle();
    vi.advanceTimersByTime(5_000);
    await panel.settle();
    expect(readsFor("2000000")).toBe(1); // the send's own fresh read, not a second from the cancelled timer
    panel.unmount();
  });

  it("a read that has not started does not go out after the panel goes away", async () => {
    const panel = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    (find(panel.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(100);
    panel.unmount();
    vi.advanceTimersByTime(5_000);
    expect(readsFor("1000000")).toBe(0);
  });

  const unknown = (step: "main" | "approval") => ({ failure: { kind: "unknown", text: "", sent: { hash: "0xab", step } } });
  const send = async (step: "main" | "approval") => {
    sendRepay.mockRejectedValue(unknown(step));
    const onChanged = vi.fn();
    const panel = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged, readNow: async () => view });
    (find(panel.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    const cta = () => find(panel.tree(), (p) => p.className === "t-cta-btn").props as { onClick: () => Promise<void>; disabled: boolean };
    expect(cta().disabled).toBe(false);
    await cta().onClick();
    await panel.settle();
    const notice = () => find(panel.tree(), (p) => p.sent !== undefined).props as unknown as { what: string; onKnown: (r: "success" | "failed") => void; readAgain: () => Promise<string>; onUnlock: () => void };
    const message = () => find(panel.tree(), (p) => p["data-testid"] === "money-message").props;
    return { panel, cta, notice, message, onChanged };
  };
  it("a repay whose result is not known is not a failure, and cannot be sent twice", async () => {
    const t = await send("main");
    expect(t.notice().what).toBe("The repay");
    expect(() => t.message()).toThrow();
    expect(t.cta().disabled).toBe(true);
    t.notice().onKnown("success");
    await t.panel.settle();
    expect(t.message()).toMatchObject({ role: "status", children: "Repay done: 1 USDC." });
    expect(() => t.notice()).toThrow();
    expect(t.onChanged).toHaveBeenCalled();
  });
  it("a repay that failed on the chain after all says so, and can be sent again", async () => {
    const t = await send("main");
    t.notice().onKnown("failed");
    await t.panel.settle();
    expect(t.message()).toMatchObject({ role: "alert", children: "The transaction failed on the chain. Nothing changed." });
    expect(t.cta().disabled).toBe(false);
  });
  it("an approval that went through late never says that the repay is done", async () => {
    const t = await send("approval");
    expect(t.notice().what).toBe("The approval for the repay");
    t.notice().onKnown("success");
    await t.panel.settle();
    expect(t.message()).toMatchObject({ role: "status", children: "The approval went through. Press Repay to go on." });
    expect(t.cta().disabled).toBe(false);
  });
  it("the lock outlives the page (a link, then Back), and a repay that never runs has a way out", async () => {
    const t = await send("main");
    t.panel.unmount();
    let next: GuardView | null = null;
    const back = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => next });
    await back.settle();
    const notice = () => find(back.tree(), (p) => p.sent !== undefined).props as unknown as ReturnType<typeof t.notice>;
    const cta = () => find(back.tree(), (p) => p.className === "t-cta-btn").props;
    expect(notice().what).toBe("The repay");
    (find(back.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await back.settle();
    vi.advanceTimersByTime(300);
    await back.settle();
    expect(cta().disabled).toBe(true);
    expect(await notice().readAgain()).toBe("failed");
    next = view;
    expect(await notice().readAgain()).toBe("read");
    notice().onUnlock();
    await back.settle();
    expect(() => notice()).toThrow();
    expect(cta().disabled).toBe(false);
    expect(find(back.tree(), (p) => p["data-testid"] === "money-message").props.children).toContain("found no result for that transaction. You can send again.");
  });
});
