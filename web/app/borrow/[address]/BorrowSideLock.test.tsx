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

vi.mock("../../moneyLock", async (orig) => ({ ...(await orig<object>()), useWithdrawLock: () => ({ unknown: { id: "w", at: 1, sent: { step: "main" }, title: "Withdraw", done: "d", withdrawn: null }, begin: vi.fn(), stop: vi.fn(), unlock: vi.fn() }) }));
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

describe("a withdrawal with an unknown result stops a borrow of the same loan", () => {
  it("keeps the borrow button off", () => {
    conn.current = { wallet: {}, walletReady: true, conn: {}, onRightNetwork: true, isOwner: true };
    const tree = mount(BorrowPanel, props).tree();
    const b = all(tree, (p) => p.className === "t-cta-btn");
    expect(b).toHaveLength(1);
    expect(b[0]?.disabled).toBe(true);
    expect(all(tree, (p) => p["data-testid"] === "borrow-other-open")).toHaveLength(1);
  });
});
