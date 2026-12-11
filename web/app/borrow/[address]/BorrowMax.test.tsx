import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: {}, walletReady: true }), WalletBar: () => null }));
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

const view = { address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", chainId: 8453, holdings: [], healthFactor: null, hasLoan: false, rule: { active: false } } as unknown as GuardView;
const stocks = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" }] as unknown as StockReserve[];

describe("the Max button of the Deposit box", () => {
  const fetchMock = vi.fn();
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    fetchMock.mockReset().mockImplementation(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true })));
    vi.stubGlobal("fetch", fetchMock);
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const mountPanel = () => mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [], limitsText: "", feePercent: "0" });
  const maxButton = (p: ReturnType<typeof mountPanel>) => find(p.tree(), (props, t) => t === "button" && props["data-testid"] === "deposit-max").props as { onClick: () => void; disabled?: boolean; "aria-label": string; children: unknown };

  it("fills the exact wallet balance, 0.01921362 NVDAc, and the box shows that exact text", async () => {
    balance.value = 1_921_362n;
    const panel = mountPanel();
    await panel.settle();
    const max = maxButton(panel);
    expect(max.disabled).toBeFalsy();
    expect(max["aria-label"]).toBe("Use all 0.01921362 NVDAc");
    expect(max.children).toBe("Max");
    max.onClick();
    await panel.settle();
    expect((find(panel.tree(), (p) => p.id === "deposit-amount").props as { value: string }).value).toBe("0.01921362");
  });
  it("then runs the same health preview as typing that amount, with the deposit leg", async () => {
    balance.value = 1_921_362n;
    const panel = mountPanel();
    await panel.settle();
    (find(panel.tree(), (p) => p.id === "borrow-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "1" } });
    maxButton(panel).onClick();
    await panel.settle();
    vi.advanceTimersByTime(300);
    await panel.settle();
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes("deposit=1921362") || String(url).includes("1921362"))).toBe(true);
  });
  it("is off with a zero balance", async () => {
    balance.value = 0n;
    const panel = mountPanel();
    await panel.settle();
    expect(maxButton(panel).disabled).toBe(true);
  });
  it("is off while the balance is not known yet", () => {
    balance.value = 1_921_362n;
    const panel = mountPanel();
    expect(maxButton(panel).disabled).toBe(true);
  });
  it("is not on the USDC Borrow box: that box has Safe max, a different button, never a full-balance Max", async () => {
    const panel = mountPanel();
    await panel.settle();
    const buttons: string[] = [];
    const walk = (n: unknown): void => {
      if (Array.isArray(n)) return n.forEach(walk);
      if (typeof n !== "object" || n === null || !("props" in n)) return;
      const el = n as { type: unknown; props: Record<string, unknown> };
      if (el.type === "button" && typeof el.props["data-testid"] === "string") buttons.push(el.props["data-testid"] as string);
      walk(el.props.children);
    };
    walk(panel.tree());
    expect(buttons.filter((b) => b.endsWith("max"))).toEqual(["deposit-max", "borrow-safe-max"]);
  });
});

describe("the Max button style", () => {
  const css = readFileSync(`${__dirname}/../../design.css`, "utf8");
  it("is a 44 px target with a visible off state, in the design tokens", () => {
    const rule = css.match(/\.t-max \{[^}]*\}/)?.[0] ?? "";
    expect(rule).toContain("min-height: 44px");
    expect(rule).toContain("min-width: 44px");
    expect(rule).not.toMatch(/#[0-9A-Fa-f]{3,8}\b/);
    expect(css).toMatch(/\.t-max:disabled \{[^}]*dashed/);
  });
});
