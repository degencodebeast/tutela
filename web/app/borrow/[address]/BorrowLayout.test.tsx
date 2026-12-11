import { describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
const conn = { current: {} as Record<string, unknown> };
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => conn.current, WalletBar: () => null }));
vi.mock("../../loan/[address]/GuardPanel", () => ({ GuardPanel: () => null }));
vi.mock("@/lib/flows", () => ({
  describeFailure: (e: unknown) => ({ text: String(e) }),
  sendBorrow: vi.fn(),
  sendDeposit: vi.fn(),
  sendWithdraw: vi.fn(),
  suppliedAssets: vi.fn(async () => 0n),
  tokenBalance: vi.fn(async () => 0n),
}));

const { BorrowPanel } = await import("./BorrowPanel");

const address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const view = { address, holdings: [], healthFactor: null, hasLoan: false, rule: { active: false } } as unknown as GuardView;
const stocks = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" }] as unknown as StockReserve[];
const props = { view, suffix: "0x" as const, stocks, costRows: [], limitsText: "", feePercent: "0" };

const all = (tree: unknown, pred: (p: Record<string, unknown>, t: unknown) => boolean): Record<string, unknown>[] => {
  const out: Record<string, unknown>[] = [];
  const walk = (n: unknown) => {
    if (Array.isArray(n)) return n.forEach(walk);
    if (n === null || typeof n !== "object") return;
    const el = n as { type?: unknown; props?: Record<string, unknown> };
    if (el.props && pred(el.props, el.type)) out.push(el.props);
    if (el.props) walk(el.props.children);
  };
  walk(tree);
  return out;
};

describe("the borrow screen layout", () => {
  it("has the two tabs from the design, with Deposit and borrow selected first", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true };
    const tabs = all(mount(BorrowPanel, props).tree(), (p) => p.role === "tab");
    expect(tabs.map((t) => t.children)).toEqual(["Deposit and borrow", "Withdraw"]);
    expect(tabs.map((t) => t["aria-selected"])).toEqual([true, false]);
  });
  it("shows no link to turn the guard on while the wallet has no loan: the loan page would say there is none", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true };
    expect(all(mount(BorrowPanel, props).tree(), (p) => p.href === `/loan/${address}`)).toHaveLength(0);
  });
  it("links to the loan page to turn the guard on when the wallet has an open loan", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true };
    const open = { ...props, view: { ...view, hasLoan: true, debtUnits: 1_000_000n } as unknown as GuardView };
    const link = find(mount(BorrowPanel, open).tree(), (p) => p.href === `/loan/${address}`).props as { children: unknown };
    expect(link.children).toBe("Turn on the guard for this loan");
  });
  it("shows the link once the page reads the loan again after a first borrow, with no reload", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true };
    const p = { ...props };
    const panel = mount(BorrowPanel, p);
    expect(all(panel.tree(), (q) => q.href === `/loan/${address}`)).toHaveLength(0);
    p.view = { ...view, hasLoan: true, debtUnits: 1_000_000n } as unknown as GuardView;
    panel.render();
    expect(all(panel.tree(), (q) => q.href === `/loan/${address}`)).toHaveLength(1);
  });
  it("shows no link to turn the guard on when the guard is already on", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true };
    const on = { ...props, view: { ...view, hasLoan: true, debtUnits: 1_000_000n, rule: { active: true } } as unknown as GuardView };
    expect(all(mount(BorrowPanel, on).tree(), (p) => p.href === `/loan/${address}`)).toHaveLength(0);
  });
  it("shows the wrong-network banner above the panel, with a switch button", () => {
    const onSwitch = vi.fn();
    conn.current = { wallet: null, walletReady: false, conn: { account: address, chainId: 1 }, onRightNetwork: false, onSwitch };
    const tree = mount(BorrowPanel, props).tree();
    const banner = find(tree, (p) => p["data-testid"] === "wrong-network").props as { children: unknown };
    expect(banner.children).toBe("Switch your wallet to Base.");
    expect(all(tree, (p) => p.children === "Switch network")).toHaveLength(1);
  });
  it("shows Connect wallet in place of the disabled submit button while no wallet is connected", () => {
    const onConnect = vi.fn();
    conn.current = { wallet: null, walletReady: false, conn: null, onRightNetwork: false, onConnect };
    const tree = mount(BorrowPanel, props).tree();
    expect(all(tree, (p) => p.className === "t-cta-btn").map((p) => p.children)).toEqual(["Connect wallet"]);
  });
});
