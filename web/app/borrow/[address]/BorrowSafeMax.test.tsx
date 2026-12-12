import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: {}, walletReady: true, conn: {}, onRightNetwork: true }), WalletBar: () => null }));
vi.mock("../../loan/[address]/GuardPanel", () => ({ GuardPanel: () => null }));
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on Base. Nothing changed.",
  describeFailure: (e: unknown) => ({ kind: "failed", text: String(e) }),
  sendBorrow: vi.fn(async () => { throw new Error("User rejected the borrow"); }),
  sendDeposit: vi.fn(),
  suppliedAssets: vi.fn(async () => 0n),
  tokenBalance: vi.fn(async () => 10n ** 9n),
}));

const { BorrowPanel } = await import("./BorrowPanel");

const ADDRESS = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const nvda = { reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" };
const stocks = [nvda] as unknown as StockReserve[];
const viewWith = (supplied: bigint) => ({ address: ADDRESS, chainId: 8453, holdings: supplied > 0n ? [{ ...nvda, supplied }] : [], healthFactor: null, hasLoan: false, rule: { active: false } }) as unknown as GuardView;
const textOf = (n: unknown): string =>
  Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null && "props" in n ? textOf((n as { props: { children?: unknown } }).props.children) : "";
type P = ReturnType<typeof mountPanel>;
const mountPanel = (view: GuardView) => mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [] });
const type = (p: P, id: string, value: string) => (find(p.tree(), (props) => props.id === id).props as { onChange: (e: unknown) => void }).onChange({ target: { value } });
const inputValue = (p: P, id: string) => (find(p.tree(), (props) => props.id === id).props as { value: string }).value;
const safeBtn = (p: P) => find(p.tree(), (props, t) => t === "button" && props["data-testid"] === "borrow-safe-max").props as { onClick: () => void; disabled?: boolean; "aria-label"?: string; children: unknown };
const figure = (p: P): string | null => {
  try {
    return textOf(find(p.tree(), (props) => props["data-testid"] === "borrow-can").props.children);
  } catch {
    return null;
  }
};

// The server's answer for a deposit amount: the safe borrow amount in USDC units. 0.01 NVDAc gives 2.39 USDC, 0.02 gives 4.78.
const safeFor: Record<string, string> = { "1000000": "2399999", "2000000": "4780000" };

describe("Safe max on the USDC Borrow box", () => {
  const fetchMock = vi.fn();
  let answer: (url: string) => Response | Promise<Response>;
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    answer = (url) => {
      const dep = /depositAmount=(\d+)/.exec(url)?.[1] ?? "";
      const max = dep === "" ? "1000000" : (safeFor[dep] ?? "0");
      return new Response(JSON.stringify({ now: "", after: "1.50", allowed: true, maxBorrow: max }));
    };
    fetchMock.mockReset().mockImplementation(async (url: string) => answer(String(url)));
    vi.stubGlobal("fetch", fetchMock);
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const settle = async (p: P) => {
    await p.settle();
    vi.advanceTimersByTime(400);
    await p.settle();
  };

  it("with nothing deposited or typed: no amount, and the button says Enter a deposit first", async () => {
    const p = mountPanel(viewWith(0n));
    await settle(p);
    expect(figure(p)).toBeNull();
    expect(safeBtn(p).disabled).toBe(true);
    expect(safeBtn(p).children).toBe("Enter a deposit first");
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it("after a valid deposit: 'You can borrow: 2.39 USDC' cut down from 2.399999, and the button says Safe max", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    await settle(p);
    expect(figure(p)).toBe("You can borrow: 2.39 USDC");
    expect(safeBtn(p).children).toBe("Safe max");
    expect(safeBtn(p).disabled).toBeFalsy();
    expect(safeBtn(p)["aria-label"]).toBe("Borrow up to 2.39 USDC");
  });
  it("does not fill the Borrow box by itself; one click fills the exact safe units", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    await settle(p);
    expect(inputValue(p, "borrow-amount")).toBe("");
    safeBtn(p).onClick();
    await p.settle();
    expect(inputValue(p, "borrow-amount")).toBe("2.399999");
  });
  it("never shows an old figure: after the deposit changes it shows a quiet loading state until the new answer", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    await settle(p);
    expect(figure(p)).toBe("You can borrow: 2.39 USDC");
    let release: (r: Response) => void = () => {};
    answer = () => new Promise<Response>((res) => (release = res));
    type(p, "deposit-amount", "0.02");
    await p.settle();
    expect(figure(p)).not.toContain("2.39");
    vi.advanceTimersByTime(400);
    await p.settle();
    expect(figure(p)).toBe("You can borrow: …");
    expect(safeBtn(p).disabled).toBe(true);
    release(new Response(JSON.stringify({ now: "", after: "1.50", allowed: true, maxBorrow: "4780000" })));
    await p.settle();
    expect(figure(p)).toBe("You can borrow: 4.78 USDC");
  });
  it("asks the server once for a burst of keys, with the deposit leg, not once per key", async () => {
    const p = mountPanel(viewWith(0n));
    for (const v of ["0", "0.0", "0.01"]) {
      type(p, "deposit-amount", v);
      await p.settle();
    }
    vi.advanceTimersByTime(400);
    await p.settle();
    const urls = fetchMock.mock.calls.map(([u]) => String(u));
    expect(urls.filter((u) => u.includes("depositAmount=1000000"))).toHaveLength(1);
    expect(urls.every((u) => u.includes("/api/after/") && u.includes("action=borrow"))).toBe(true);
  });
  it("with a deposit typed, a change of the deposit on the chain waits for the new answer and never fills the old amount", async () => {
    const props: Parameters<typeof BorrowPanel>[0] = { view: viewWith(250_000_000n), suffix: "0x", stocks, costRows: [] };
    const p = mount(BorrowPanel, props);
    type(p, "deposit-amount", "0.01");
    await settle(p);
    expect(figure(p)).toBe("You can borrow: 2.39 USDC");
    let release: (r: Response) => void = () => {};
    answer = () => new Promise<Response>((res) => (release = res));
    // A withdraw elsewhere: the page's refresh brings less stock on the chain.
    props.view = viewWith(200_000_000n);
    p.render();
    await settle(p);
    expect(figure(p)).toBe("You can borrow: …");
    expect(safeBtn(p).disabled).toBe(true);
    safeBtn(p).onClick();
    await p.settle();
    expect(inputValue(p, "borrow-amount")).toBe("");
    release(new Response(JSON.stringify({ now: "", after: "1.50", allowed: true, maxBorrow: "1900000" })));
    await p.settle();
    expect(figure(p)).toBe("You can borrow: 1.9 USDC");
  });
  it("shows nothing for a failed read, and no old number", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    await settle(p);
    answer = () => new Response("{}", { status: 500 });
    type(p, "deposit-amount", "0.02");
    await settle(p);
    expect(figure(p)).toBeNull();
    expect(safeBtn(p).disabled).toBe(true);
  });
  it("uses an existing deposit when nothing is typed", async () => {
    const p = mountPanel(viewWith(250_000_000n));
    await settle(p);
    expect(figure(p)).toBe("You can borrow: 1 USDC");
    expect(fetchMock.mock.calls.some(([u]) => !String(u).includes("depositAmount"))).toBe(true);
  });
});

describe("Safe max after a withdraw changes the deposit on the chain", () => {
  // The chain: what the wallet has deposited. The server reads it there, so the request does not name it.
  let onChain = 87_726n;
  const maxFor = (supplied: bigint) => (supplied * 55_740n) / 87_726n; // the safe USDC units: health factor 1.40 at this borrow
  const afterFor = (supplied: bigint, units: bigint) => (units === 0n ? 99 : (1.4 * Number(maxFor(supplied))) / Number(units));
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      const units = BigInt(/amount=(\d+)/.exec(String(url))?.[1] ?? "1");
      const after = afterFor(onChain, units);
      return new Response(JSON.stringify({ now: "", after: after.toFixed(2), allowed: after >= 1.4, maxBorrow: maxFor(onChain).toString() }));
    }));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it("fills an amount from the deposit left, at or below 'You can borrow', whose health factor after is at least 1.40", async () => {
    onChain = 87_726n;
    const props: Parameters<typeof BorrowPanel>[0] = { view: viewWith(onChain), suffix: "0x", stocks, costRows: [] };
    const p = mount(BorrowPanel, props);
    for (let i = 0; i < 2; i++) { await p.settle(); vi.advanceTimersByTime(400); await p.settle(); }
    expect(figure(p)).toBe("You can borrow: 0.05 USDC");
    // The withdraw went through: the chain has less, and the page's refresh brings the new deposit.
    onChain = 82_726n;
    props.view = viewWith(onChain);
    p.render();
    for (let i = 0; i < 2; i++) { await p.settle(); vi.advanceTimersByTime(400); await p.settle(); }
    safeBtn(p).onClick();
    for (let i = 0; i < 2; i++) { await p.settle(); vi.advanceTimersByTime(400); await p.settle(); }
    const filled = BigInt(Math.round(Number(inputValue(p, "borrow-amount")) * 1e6));
    expect(filled).toBe(maxFor(82_726n));
    expect(afterFor(onChain, filled)).toBeGreaterThanOrEqual(1.4);
    expect(figure(p)).toBe("You can borrow: 0.05 USDC");
    expect(textOf(p.tree())).not.toContain("too risky");
  });
});

describe("one request per deposit change", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "", after: "1.50", allowed: true, maxBorrow: "2399999" })));
    vi.stubGlobal("fetch", fetchMock);
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it("a deposit change with a borrow typed sends one request, and the figure still shows", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "borrow-amount", "1");
    await p.settle(); vi.advanceTimersByTime(400); await p.settle();
    fetchMock.mockClear();
    type(p, "deposit-amount", "0.01");
    await p.settle(); vi.advanceTimersByTime(400); await p.settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(textOf(p.tree())).toContain("You can borrow: 2.39 USDC");
  });
  it("typing the borrow after the deposit does not hide the figure or ask again for it", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    await p.settle(); vi.advanceTimersByTime(400); await p.settle();
    type(p, "borrow-amount", "1");
    await p.settle();
    expect(textOf(p.tree())).toContain("You can borrow: 2.39 USDC");
  });
});

describe("rev-101b: Safe max after the deposit went through and the borrow did not", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async (url: string) => {
      if (String(url).includes("/guard")) return new Response(JSON.stringify({ debtUnits: "0" }));
      return new Response(JSON.stringify({ now: "", after: "1.50", allowed: true, maxBorrow: "2399999" }));
    }));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it("does not say Enter a deposit first", async () => {
    const p = mountPanel(viewWith(0n));
    type(p, "deposit-amount", "0.01");
    type(p, "borrow-amount", "1");
    (find(p.tree(), (props, t) => t === "input" && props.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    for (let i = 0; i < 3; i++) { await p.settle(); vi.advanceTimersByTime(400); await p.settle(); }
    const btn = find(p.tree(), (props, t) => t === "button" && String(props.className ?? "") === "t-cta-btn").props as { onClick: () => Promise<void>; disabled?: boolean; children: unknown };
    expect(btn.disabled).toBeFalsy();
    await btn.onClick();
    for (let i = 0; i < 3; i++) { await p.settle(); vi.advanceTimersByTime(400); await p.settle(); }
    expect(textOf(p.tree())).toContain("Your deposit went through");
    expect(safeBtn(p).children).not.toBe("Enter a deposit first");
  });
});
