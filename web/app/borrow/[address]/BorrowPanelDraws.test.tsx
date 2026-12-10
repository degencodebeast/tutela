import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StockReserve } from "@/lib/borrowApi";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
// As the real hook does, a NEW wallet object on every draw. A page that keys its reads on that object draws for ever; the count stops
// such a loop with an error, so the test fails and never hangs.
const draws = vi.hoisted(() => ({ n: 0 }));
vi.mock("../../WalletConnection", () => ({
  useWalletConnection: () => {
    draws.n += 1;
    if (draws.n > 200) throw new Error("the borrow panel draws in a loop");
    return { wallet: { account: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65" }, walletReady: true, conn: { account: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", chainId: 8453 } };
  },
  WalletBar: () => null,
}));
vi.mock("../../loan/[address]/GuardPanel", () => ({ GuardPanel: () => null }));
const tokenBalance = vi.fn(async () => 1_000_000_000n);
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "",
  describeFailure: () => ({ kind: "failed", text: "" }),
  sendBorrow: vi.fn(),
  sendDeposit: vi.fn(),
  suppliedAssets: vi.fn(async () => 0n),
  tokenBalance: (...a: unknown[]) => tokenBalance(...(a as [])),
}));

const { BorrowPanel } = await import("./BorrowPanel");

const view = { address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65", chainId: 8453, holdings: [], healthFactor: null, hasLoan: false, rule: { active: false } } as unknown as GuardView;
const stocks = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0x0000000000000000000000000000000000000005" }] as unknown as StockReserve[];

beforeEach(() => {
  draws.n = 0;
  tokenBalance.mockClear();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true }))));
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
});
afterEach(() => vi.unstubAllGlobals());

describe("the borrow panel with a connected wallet", () => {
  it("settles after it reads the wallet's stock: it does not draw again and again", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [], limitsText: "", feePercent: "0" });
    for (let i = 0; i < 5; i++) await panel.settle();
    const settled = draws.n;
    for (let i = 0; i < 5; i++) await panel.settle();
    expect(draws.n).toBe(settled);
    expect(draws.n).toBeLessThan(20);
    const help = find(panel.tree(), (p) => p["data-testid"] === "deposit-help") as { props: { children: string } };
    expect(help.props.children).toContain("In your wallet: 10 NVDAc.");
  });

  it("reads the wallet's stock once, not once per key typed", async () => {
    const panel = mount(BorrowPanel, { view, suffix: "0x", stocks, costRows: [], limitsText: "", feePercent: "0" });
    await panel.settle();
    const reads = tokenBalance.mock.calls.length;
    const input = (id: string) => find(panel.tree(), (p) => p.id === id).props as { onChange: (e: unknown) => void };
    for (const v of ["1", "12", "123", "1234"]) {
      input("deposit-amount").onChange({ target: { value: v } });
      await panel.settle();
    }
    expect(reads).toBe(1);
    expect(tokenBalance.mock.calls.length).toBe(1);
  });
});
