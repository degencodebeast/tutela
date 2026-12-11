import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: {}, walletReady: true, conn: {}, onRightNetwork: true }), WalletBar: () => null }));
vi.mock("../../loan/[address]/GuardPanel", () => ({ GuardPanel: () => null }));
const balance = vi.hoisted(() => ({ value: 1_921_362n as bigint }));
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on Base. Nothing changed.",
  describeFailure: (e: unknown) => ({ kind: "failed", text: String(e) }),
  sendBorrow: vi.fn(),
  sendDeposit: vi.fn(),
  suppliedAssets: vi.fn(async () => 0n),
  tokenBalance: vi.fn(async () => balance.value),
}));

const { BorrowPanel } = await import("./BorrowPanel");

const ADDRESS = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const nvda = { reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" };
const stocks = [nvda] as unknown as StockReserve[];
const viewWith = (supplied: bigint) => ({ address: ADDRESS, chainId: 8453, holdings: supplied > 0n ? [{ ...nvda, supplied }] : [], healthFactor: null, hasLoan: false, rule: { active: false } }) as unknown as GuardView;
const textOf = (n: unknown): string =>
  Array.isArray(n) ? n.map(textOf).join("") : typeof n === "string" || typeof n === "number" ? String(n) : typeof n === "object" && n !== null && "props" in n ? textOf((n as { props: { children?: unknown } }).props.children) : "";
const mountPanel = (view: GuardView) => mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [], limitsText: "", feePercent: "0" });
const type = (p: ReturnType<typeof mountPanel>, id: string, value: string) => (find(p.tree(), (props) => props.id === id).props as { onChange: (e: unknown) => void }).onChange({ target: { value } });
const cta = (p: ReturnType<typeof mountPanel>) => find(p.tree(), (props) => props.className === "t-cta-btn").props as { disabled?: boolean; children: unknown };

describe("the borrow form, labels and helpers", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true })));
    vi.stubGlobal("fetch", fetchMock);
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    balance.value = 1_921_362n;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("labels the two boxes '1. Stock to deposit' and '2. USDC to borrow', each with the placeholder 0.00", async () => {
    const p = mountPanel(viewWith(0n));
    await p.settle();
    expect(textOf(find(p.tree(), (props, t) => t === "label" && props.htmlFor === "deposit-amount").props.children)).toBe("1. Stock to deposit");
    expect(textOf(find(p.tree(), (props, t) => t === "label" && props.htmlFor === "borrow-amount").props.children)).toBe("2. USDC to borrow");
    expect((find(p.tree(), (props) => props.id === "deposit-amount").props as { placeholder?: string }).placeholder).toBe("0.00");
    expect((find(p.tree(), (props) => props.id === "borrow-amount").props as { placeholder?: string }).placeholder).toBe("0.00");
  });
  it("shows 'In wallet: <amount> <stock>' top right with the amount cut down to 4 decimals and the exact one in the title", async () => {
    const p = mountPanel(viewWith(0n));
    await p.settle();
    const w = find(p.tree(), (props) => props["data-testid"] === "deposit-wallet").props as { title?: string; children: unknown };
    expect(textOf(w.children)).toBe("In wallet: 0.0192 NVDAc");
    expect(w.title).toBe("0.01921362 NVDAc");
  });
  it("never says 'Leave this empty to borrow against it.' when the deposit is 0", async () => {
    const p = mountPanel(viewWith(0n));
    await p.settle();
    expect(textOf(p.tree())).not.toMatch(/Leave this empty|Leave empty|Already deposited/);
  });
  it("with an existing deposit, says 'Already deposited: X. Leave this empty to borrow against it.'", async () => {
    const p = mountPanel(viewWith(250_000_000n));
    await p.settle();
    expect(textOf(find(p.tree(), (props) => props["data-testid"] === "deposit-help").props.children)).toBe("Already deposited: 2.5. Leave this empty to borrow against it.");
  });

  it("the disabled button names the next missing thing, in order", async () => {
    const p = mountPanel(viewWith(0n));
    await p.settle();
    expect(cta(p).disabled).toBe(true);
    expect(cta(p).children).toBe("Enter an amount to deposit");
    type(p, "deposit-amount", "0.01");
    await p.settle();
    expect(cta(p).children).toBe("Enter an amount to borrow");
    type(p, "borrow-amount", "1");
    await p.settle();
    expect(cta(p).children).toBe("Tick the box above");
    (find(p.tree(), (props) => props.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await p.settle();
    vi.advanceTimersByTime(400);
    await p.settle();
    expect(cta(p).children).toBe("Deposit and borrow");
    expect(cta(p).disabled).toBeFalsy();
  });
  it("with an existing deposit the box is not asked for a deposit first", async () => {
    const p = mountPanel(viewWith(250_000_000n));
    await p.settle();
    expect(cta(p).children).toBe("Enter an amount to borrow");
  });
});

describe("the focus ring of the amount boxes", () => {
  const css = readFileSync(`${__dirname}/../../design.css`, "utf8");
  it("rings the whole rounded box and none on the inner input", () => {
    expect(css).toMatch(/\.tutela \.t-input input:focus[^{]*\{[^}]*outline: none/);
    expect(css).toMatch(/\.tutela \.t-input:has\(input:focus\)\s*\{[^}]*outline: 3px solid var\(--focus\)[^}]*outline-offset: 2px/);
  });
});

describe("the wallet balance after a deposit and a borrow", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true }))));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    balance.value = 1_921_362n;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  it("once the deposit is done (the borrow still pending), the page never shows the old balance: it shows the new one or none", async () => {
    const flows = await import("@/lib/flows");
    vi.mocked(flows.sendDeposit).mockImplementationOnce(async () => {
      balance.value = 921_362n; // the deposit took 0.01 NVDAc
      return null as never;
    });
    vi.mocked(flows.sendBorrow).mockReturnValueOnce(new Promise(() => {})); // the borrow is still being sent: the deposit is done
    const p = mountPanel(viewWith(0n));
    await p.settle();
    type(p, "deposit-amount", "0.01");
    type(p, "borrow-amount", "1");
    await p.settle();
    (find(p.tree(), (props) => props.type === "checkbox").props as { onChange: (e: unknown) => void }).onChange({ target: { checked: true } });
    await p.settle();
    vi.advanceTimersByTime(400);
    await p.settle();
    void (find(p.tree(), (props) => props.className === "t-cta-btn").props as { onClick: () => Promise<void> }).onClick();
    for (let i = 0; i < 6; i++) await p.settle();
    const shown = textOf(p.tree());
    expect(shown).not.toContain("In wallet: 0.0192");
    expect(shown === "" || shown.includes("In wallet: 0.0092") || !shown.includes("In wallet")).toBe(true);
    expect(vi.mocked(flows.sendBorrow)).toHaveBeenCalledTimes(1);
  });
});

describe("the borrow consent box", () => {
  it("says only the eligibility statements, with the Terms link, and the box is required", async () => {
    const p = mountPanel(viewWith(0n));
    await p.settle();
    const label = find(p.tree(), (props) => props.className === "consent t-field").props as { children: unknown };
    expect(textOf(label.children)).toBe("I confirm I am not a US person and am eligible under my local law. Terms");
    expect(textOf(label.children)).not.toMatch(/guard sells/);
    const terms = find(label.children as never, (props, t) => t === "a" && props.href === "/terms").props as { target?: string; rel?: string };
    expect(terms.target).toBe("_blank");
    expect(terms.rel).toBe("noreferrer");
  });
});

describe("the wallet balance after a withdraw", () => {
  it("reads the wallet's stock again when the withdraw tab says it changed something", async () => {
    const flows = await import("@/lib/flows");
    const p = mountPanel(viewWith(0n));
    await p.settle();
    // The Withdraw tab is its own component; the page hands it onChanged.
    const tab = find(p.tree(), (props, t) => t === "button" && props.role === "tab" && props.children === "Withdraw").props as { onClick: () => void };
    tab.onClick();
    await p.settle();
    const withdraw = find(p.tree(), (props) => typeof props.onChanged === "function" && props.lock !== undefined).props as { onChanged: () => void };
    const before = vi.mocked(flows.tokenBalance).mock.calls.length;
    balance.value = 5_000_000n; // the withdraw brought stock back to the wallet
    withdraw.onChanged();
    await p.settle();
    expect(vi.mocked(flows.tokenBalance).mock.calls.length).toBeGreaterThan(before);
  });
});
