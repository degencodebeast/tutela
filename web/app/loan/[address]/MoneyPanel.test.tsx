import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const sendRepay = vi.fn();
const sendWithdraw = vi.fn();
const sendSupply = vi.fn();
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on Base. Nothing changed.",
  describeFailure: (e: unknown) => (e as { failure?: unknown }).failure ?? ((e as { code?: unknown }).code === 4001 ? { kind: "rejected", text: "rejected" } : undefined) ?? { kind: "failed", text: String(e) },
  sendRepay: (...a: unknown[]) => sendRepay(...a),
  sendSupply: (...a: unknown[]) => sendSupply(...a),
  sendWithdraw: (...a: unknown[]) => sendWithdraw(...a),
  usdcBalance: vi.fn(async () => 10n ** 12n),
}));

const { MoneyPanel } = await import("./MoneyPanel");
const flows = await import("@/lib/flows");

const view = { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", chainId: 8453, holdings: [], rule: { active: false }, debtUnits: 5_000_000_000n, healthFactor: null } as unknown as GuardView;

describe("MoneyPanel and the health factor after read", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "1.30", after: "1.50", allowed: true })));
    vi.stubGlobal("fetch", fetchMock);
    sendRepay.mockReset();
    sendWithdraw.mockReset();
    sendSupply.mockReset();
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
    const notice = () => find(panel.tree(), (p) => p.sent !== undefined).props as unknown as { what: string; twice: string | null; onKnown: (r: "success" | "failed") => void; readAgain: () => Promise<string>; onUnlock: (checked: boolean) => void };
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
    expect(t.message()).toMatchObject({ role: "status", children: "You repaid 1 USDC." });
    expect(() => t.notice()).toThrow();
    expect(t.onChanged).toHaveBeenCalled();
  });
  it("a repay that failed on the chain after all says so, and can be sent again", async () => {
    const t = await send("main");
    t.notice().onKnown("failed");
    await t.panel.settle();
    expect(t.message()).toMatchObject({ role: "alert", children: "The transaction failed on Base. Nothing changed." });
    expect(t.cta().disabled).toBe(false);
  });
  it("an approval that went through late never says that the repay is done", async () => {
    const t = await send("approval");
    expect(t.notice().what).toBe("The permission for the repay");
    t.notice().onKnown("success");
    await t.panel.settle();
    expect(t.message()).toMatchObject({ role: "status", children: "Permission granted. Press Repay to continue." });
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
    notice().onUnlock(true);
    await back.settle();
    expect(() => notice()).toThrow();
    expect(cta().disabled).toBe(false);
    expect(find(back.tree(), (p) => p["data-testid"] === "money-message").props.children).toContain("We couldn't find a result for that transaction, so you can send again.");
  });

  it("when the debt becomes 0 the page moves to Withdraw, clears the amount, and enables no send by itself", async () => {
    const owing = { ...view, debtUnits: 10_000_000n, holdings: [{ reserveId: 0, symbol: "AAPLc", decimals: 0, supplied: 50n }] } as unknown as GuardView;
    const onTab = vi.fn();
    const props = { view: owing, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab, onChanged: vi.fn(), readNow: async () => owing };
    const p = mount(MoneyPanel, props);
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "10" } });
    await p.settle();
    expect(onTab).not.toHaveBeenCalled();
    props.view = { ...owing, debtUnits: 0n } as unknown as GuardView;
    p.render();
    await p.settle();
    expect(onTab).toHaveBeenCalledWith("withdraw");
    expect((find(p.tree(), (x) => x.id === "money-amount").props as { value: string }).value).toBe("");
  });
  it("a repay that took the debt to 0 keeps its done message across the move to Withdraw", async () => {
    sendRepay.mockResolvedValue("0x1");
    const owing = { ...view, debtUnits: 10_000_000n, holdings: [] } as unknown as GuardView;
    const props = { view: owing, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => owing };
    const p = mount(MoneyPanel, props);
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "10" } });
    await p.settle();
    vi.advanceTimersByTime(300);
    await p.settle();
    await (find(p.tree(), (x) => x.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await p.settle();
    const msg = () => find(p.tree(), (x) => x["data-testid"] === "money-message").props.children;
    expect(msg()).toContain("You repaid 10 USDC.");
    props.view = { ...owing, debtUnits: 0n } as unknown as GuardView;
    p.render();
    await p.settle();
    expect(msg()).toContain("You repaid 10 USDC.");
  });
  it("a repay larger than the wallet's USDC says how much there is and sends nothing", async () => {
    // Every balance read sees 0.5 USDC: the Max button's read on load and the check at submit.
    vi.mocked(flows.usdcBalance).mockResolvedValue(500_000n);
    const p = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await p.settle();
    vi.advanceTimersByTime(300);
    await p.settle();
    await (find(p.tree(), (x) => x.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await p.settle();
    expect(find(p.tree(), (x) => x["data-testid"] === "money-message").props).toMatchObject({ role: "alert", children: "You only have 0.5 USDC in your wallet." });
    expect(sendRepay).not.toHaveBeenCalled();
    vi.mocked(flows.usdcBalance).mockImplementation(async () => 10n ** 12n);
  });
  it("names the new health factor and the page limit for a withdraw", async () => {
    const p = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "withdraw" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    await p.settle();
    const after = find(p.tree(), (x) => x["data-testid"] === "health-after");
    const words = JSON.stringify(after);
    expect(words).toContain("New health factor");
    expect(words).toContain("Liquidation happens at 1.00. This site won't let you withdraw below 1.40.");
    expect(words).not.toContain('"after"');
  });
  it("never moves the tab while a send is open", async () => {
    sendRepay.mockRejectedValue(unknown("main"));
    const owing = { ...view, debtUnits: 10_000_000n, holdings: [] } as unknown as GuardView;
    const onTab = vi.fn();
    const props = { view: owing, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab, onChanged: vi.fn(), readNow: async () => owing };
    const p = mount(MoneyPanel, props);
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await p.settle();
    vi.advanceTimersByTime(300);
    await p.settle();
    await (find(p.tree(), (x) => x.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await p.settle();
    props.view = { ...owing, debtUnits: 0n } as unknown as GuardView;
    p.render();
    await p.settle();
    expect(onTab).not.toHaveBeenCalled();
  });

  /** The panel on one tab with "1" in the box, ready to send. */
  const ready = async (tab: "repay" | "withdraw" | "supply", readNow: () => Promise<GuardView | null>, wallet: object = {}) => {
    const stocked = { ...view, holdings: [{ reserveId: 0, symbol: "AAPLc", decimals: 0, supplied: 10n }] } as unknown as GuardView;
    const p = mount(MoneyPanel, { view: stocked, wallet: wallet as never, walletReady: true, tab, onTab: vi.fn(), onChanged: vi.fn(), readNow });
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await p.settle();
    vi.advanceTimersByTime(300);
    await p.settle();
    const cta = () => find(p.tree(), (x) => x.className === "t-cta-btn").props as { onClick: () => Promise<void>; disabled: boolean };
    const notice = () => find(p.tree(), (x) => x.sent !== undefined).props as unknown as { twice: string | null; sent: { hash: string | null }; readAgain: () => Promise<string> };
    return { p, cta, notice };
  };
  const supplied = (n: bigint) => ({ ...view, holdings: [{ reserveId: 0, symbol: "AAPLc", decimals: 0, supplied: n }] }) as unknown as GuardView;

  it("only a withdrawal is hard to unlock; a second repay or supply only lowers the risk", async () => {
    sendWithdraw.mockRejectedValue(unknown("main"));
    const w = await ready("withdraw", async () => supplied(10n));
    await w.cta().onClick();
    await w.p.settle();
    expect(w.notice().twice).toBe("withdraw twice");
    w.p.unmount();
    sessionStorage.removeItem(`tutela:withdraw-sent:8453:${view.address.toLowerCase()}`);
    expect((await send("main")).notice()).toMatchObject({ twice: null });
  });
  it("a withdrawal with no hash: the supply before and now says whether it ran", async () => {
    sendWithdraw.mockRejectedValue(unknown("main"));
    let now: GuardView | null = supplied(10n);
    const w = await ready("withdraw", async () => now);
    await w.cta().onClick();
    await w.p.settle();
    expect(await w.notice().readAgain()).toBe("unchanged");
    now = supplied(9n);
    expect(await w.notice().readAgain()).toBe("read");
    now = null;
    expect(await w.notice().readAgain()).toBe("failed");
  });
  it("an unknown withdrawal does not lock repay and supply", async () => {
    sendWithdraw.mockRejectedValue(unknown("main"));
    const w = await ready("withdraw", async () => supplied(10n));
    await w.cta().onClick();
    await w.p.settle();
    expect(w.cta().disabled).toBe(true);
    const r = await ready("repay", async () => supplied(10n));
    expect(r.notice().twice).toBe("withdraw twice");
    expect(r.cta().disabled).toBe(false);
    sendRepay.mockResolvedValue("0x1");
    await r.cta().onClick();
    await r.p.settle();
    expect(r.notice().twice).toBe("withdraw twice"); // the repay does not take the notice away
  });
  it("the late rejection of a send that the user stopped waiting for leaves a newer lock alone", async () => {
    let reject: (e: unknown) => void = () => {};
    sendWithdraw.mockReturnValueOnce(new Promise((_, r) => (reject = r))).mockRejectedValue({ failure: { kind: "unknown", text: "", sent: { hash: null, reason: "x", step: "main" } } });
    const w = await ready("withdraw", async () => supplied(10n));
    const stop = async () => {
      (find(w.p.tree(), (x) => x.children === "Stop waiting").props as { onClick: () => void }).onClick();
      await w.p.settle();
    };
    void w.cta().onClick();
    await w.p.settle();
    await stop();
    (w.notice() as unknown as { onUnlock: (c: boolean) => void }).onUnlock(false);
    await w.p.settle();
    await w.cta().onClick();
    await w.p.settle();
    expect(w.cta().disabled).toBe(true);
    reject(Object.assign(new Error("no"), { code: 4001 }));
    await w.p.settle();
    expect(w.cta().disabled).toBe(true);
    expect(w.notice().sent.hash).toBeNull();
  });
  it.each([["repay", null], ["supply", null], ["withdraw", "withdraw twice"]] as const)("a reload while the wallet asks (%s) locks the page that comes back, with the same way out as today", async (tab, twice) => {
    const asking = async (w: { onAsking?: (step: "main") => void }) => {
      w.onAsking?.("main");
      await new Promise(() => {});
    };
    for (const m of [sendRepay, sendWithdraw, sendSupply]) m.mockImplementation(asking);
    const t = await ready(tab, async () => supplied(10n));
    void t.cta().onClick();
    await t.p.settle();
    expect(() => t.notice()).toThrow(); // the form that asked says to confirm in the wallet, not that the result is not known
    t.p.unmount();
    const again = await ready(tab, async () => supplied(10n));
    expect(again.notice()).toMatchObject({ twice, sent: { hash: null } });
    expect(again.cta().disabled).toBe(true);
    if (twice !== null) return;
    // A repay or a supply only lowers the risk: "Unlock now" frees the form at once, as today.
    (again.notice() as unknown as { onUnlock: (c: boolean) => void }).onUnlock(false);
    await again.p.settle();
    expect(() => again.notice()).toThrow();
    expect(again.cta().disabled).toBe(false);
  });
  it.each([["repay", null], ["withdraw", "withdraw twice"]] as const)("a hung wallet prompt (%s) has a way out, and nothing is sent after it", async (tab, twice) => {
    const requests: string[] = [];
    let go: () => void = () => {};
    const hung = async (w: { provider: { request: (a: { method: string }) => Promise<unknown> } }) => {
      await new Promise<void>((r) => (go = r));
      await w.provider.request({ method: "eth_sendTransaction" });
    };
    sendRepay.mockImplementation(hung);
    sendWithdraw.mockImplementation(hung);
    const t = await ready(tab, async () => supplied(10n), { provider: { request: async (a: { method: string }) => requests.push(a.method) } });
    void t.cta().onClick();
    await t.p.settle();
    (find(t.p.tree(), (x) => x.children === "Stop waiting").props as { onClick: () => void }).onClick();
    await t.p.settle();
    expect(t.notice()).toMatchObject({ twice, sent: { hash: null } });
    expect(t.cta().disabled).toBe(true);
    go();
    await t.p.settle();
    expect(requests).toEqual([]);
    expect(() => t.notice()).toThrow(); // refused before it was sent, so nothing is unknown
    expect(t.cta().disabled).toBe(false);
  });
});

describe("MoneyPanel: a repay of the whole loan", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("shows No debt after, never Aave's no-debt number", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.30", after: "115792089237316195423570985008687907853269984665640564039457.58", allowed: true }))));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    const panel = mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab: "repay" as const, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
    (find(panel.tree(), (p) => p.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "5000" } });
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    await panel.settle();
    expect(find(panel.tree(), (p) => p["data-testid"] === "health-after-value").props.children).toBe("No debt");
    expect(find(panel.tree(), (p) => p.className === "now").props.children).toBe("No debt");
  });
});

const HASH = `0x${"ab".repeat(30)}cdef`;
const { TxLine } = await import("../../TxLine");
/** The transaction line under the message, drawn (the harness does not draw child components). */
const txLine = (tree: unknown) => {
  const el = find(tree as never, (_, t) => t === TxLine);
  return find(TxLine(el.props as never), (x) => x["data-testid"] === "tx-line");
};
/** The text of a tree, with each element's text joined. */
const textIn = (n: unknown): string =>
  Array.isArray(n) ? n.map(textIn).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null && "props" in n ? textIn((n as { props: { children?: unknown } }).props.children) : "";

describe("the done message names the transaction", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.30", after: "1.50", allowed: true }))));
    for (const s of [sendRepay, sendWithdraw, sendSupply]) s.mockReset().mockResolvedValue(HASH);
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const nvda = { reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 10n ** 9n, underlying: "0x0000000000000000000000000000000000000005" };
  const done = async (tab: "repay" | "withdraw" | "supply", mode: string) => {
    const v = { ...view, mode, holdings: [nvda] } as unknown as GuardView;
    const p = mount(MoneyPanel, { view: v, wallet: {} as never, walletReady: true, tab, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => v });
    (find(p.tree(), (x) => x.id === "money-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    await p.settle();
    vi.advanceTimersByTime(300);
    await p.settle();
    await (find(p.tree(), (x) => x.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    await p.settle();
    return p;
  };
  it.each([
    ["repay", "You repaid 1 USDC."],
    ["withdraw", "You withdrew 1 NVDAc."],
    ["supply", "You deposited 1 NVDAc."],
  ] as const)("%s on Base: the short hash and the Basescan link", async (tab, text) => {
    const p = await done(tab, "mainnet");
    expect(textIn(find(p.tree(), (x) => x["data-testid"] === "money-message").props.children)).toBe(text);
    const line = txLine(p.tree());
    expect(textIn(line.props.children)).toContain("0xabab...cdef");
    expect(find(line.props.children, (x) => x["data-testid"] === "tx-basescan").props).toMatchObject({ href: `https://basescan.org/tx/${HASH}`, children: "View on Basescan" });
  });
  it("on a copy of Base: the short hash and no Basescan link, as on a rescue receipt", async () => {
    const p = await done("repay", "fork");
    const line = txLine(p.tree());
    expect(textIn(line.props.children)).toContain("0xabab...cdef");
    expect(textIn(line.props.children)).toContain("Basescan doesn't have it");
    expect(() => find(line.props.children, (x) => x["data-testid"] === "tx-basescan")).toThrow();
  });
});
