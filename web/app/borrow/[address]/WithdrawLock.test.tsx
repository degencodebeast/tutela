import { beforeEach, describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const sendWithdraw = vi.fn();
vi.mock("@/lib/flows", () => ({
  describeFailure: (e: unknown) => ({ kind: "failed", text: String(e) }),
  sendWithdraw: (...a: unknown[]) => sendWithdraw(...a),
}));
vi.mock("../../UnknownResult", () => ({ UnknownResult: () => null }));

const { WithdrawTab } = await import("./WithdrawTab");

const view = {
  address: "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65",
  chainId: 8453,
  mode: "mainnet",
  healthFactor: "1.80",
  holdings: [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 100_000_000n }],
} as unknown as GuardView;

const begin = vi.fn();
const lock = (unknown: unknown = null) => ({ unknown, begin, stop: vi.fn(), unlock: vi.fn() });
const send = { wallet: { tag: "locked" }, keep: vi.fn(), release: vi.fn(), stopped: () => false };

function setup(over: Record<string, unknown> = {}) {
  const props = { view, wallet: { tag: "w" }, walletReady: true, connected: true, onChanged: vi.fn(), readNow: async () => view, lock: lock(), busy: false, setBusy: vi.fn(), blocked: false, onConnect: vi.fn(), ...over };
  return { props, panel: mount(WithdrawTab as never, props as never) };
}
const button = (panel: ReturnType<typeof mount>, label: string) => find(panel.tree(), (p) => p.children === label).props as { disabled?: boolean; onClick: () => unknown };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.80", after: "1.50", allowed: true }))));
  begin.mockReset().mockReturnValue(send);
  sendWithdraw.mockReset();
});

describe("the Withdraw tab uses the loan's shared withdraw lock", () => {
  it("is off while a withdrawal of this loan has an unknown result", () => {
    const { panel } = setup({ lock: lock({ id: "x", at: 1, sent: { step: "main" }, title: "Withdraw", done: "d", withdrawn: null }) });
    expect(button(panel, "Withdraw stock").disabled).toBe(true);
  });
  it("is off while the parent says a send is in flight, so a tab change cannot start a second one", () => {
    const { panel } = setup({ busy: true });
    expect(button(panel, "Working...").disabled).toBe(true);
  });
  it("is off while a borrow of this loan is in flight or unknown", () => {
    const { panel } = setup({ blocked: true });
    expect(button(panel, "Withdraw stock").disabled).toBe(true);
  });
  it("begins the send on the shared lock and sends with the lock's wallet", async () => {
    const { panel, props } = setup();
    (find(panel.tree(), (p) => p.id === "withdraw-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "0.5" } });
    await panel.settle();
    await new Promise((r) => setTimeout(r, 350));
    await panel.settle();
    await button(panel, "Withdraw stock").onClick();
    expect(begin).toHaveBeenCalledTimes(1);
    expect(sendWithdraw).toHaveBeenCalledWith(send.wallet, 5, 50_000_000n);
    expect(props.setBusy).toHaveBeenCalledWith(true);
  });
  it("the done message names the transaction: the short hash and the Basescan link", async () => {
    const hash = `0x${"ab".repeat(30)}cdef`;
    sendWithdraw.mockResolvedValue(hash);
    const { panel } = setup();
    (find(panel.tree(), (p) => p.id === "withdraw-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "0.5" } });
    await panel.settle();
    await new Promise((r) => setTimeout(r, 350));
    await panel.settle();
    await button(panel, "Withdraw stock").onClick();
    await panel.settle();
    expect(find(panel.tree(), (p) => p["data-testid"] === "withdraw-message").props.children).toBe("You withdrew 0.5 NVDAc.");
    const { TxLine } = await import("../../TxLine");
    const line = find(TxLine(find(panel.tree(), (_, t) => t === TxLine).props as never), (p) => p["data-testid"] === "tx-line");
    expect(find(line.props.children, (p) => p.className === "mono").props.children).toBe("0xabab...cdef");
    expect(find(line.props.children, (p) => p["data-testid"] === "tx-basescan").props).toMatchObject({ href: `https://basescan.org/tx/${hash}`, children: "View on Basescan" });
  });
  it("says why while a borrow is open", () => {
    const { panel } = setup({ blocked: true });
    expect(find(panel.tree(), (p) => p["data-testid"] === "withdraw-other-open").props).toBeTruthy();
  });
  it("shows Connect wallet in place of the disabled button when no wallet is connected", () => {
    const { panel } = setup({ wallet: null, walletReady: false, connected: false });
    expect(button(panel, "Connect wallet")).toBeTruthy();
  });
});

describe("the Withdraw tab's risk warning", () => {
  it("warns above the button from the after-check answer, saying Withdraw less when blocked", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.80", after: "1.39", allowed: false }))));
      const { panel } = setup();
      (find(panel.tree(), (p) => p.id === "withdraw-amount").props as { onChange: (e: unknown) => void }).onChange({ target: { value: "0.1" } });
      await panel.settle();
      vi.advanceTimersByTime(300);
      await panel.settle();
      await panel.settle();
      const w = find(panel.tree(), (p) => "warning" in p && "testIds" in p).props as { warning: { blocked: boolean; lines: string[] }; testIds: { blocked: string } };
      expect(w.warning).toMatchObject({ blocked: true, title: "This amount is too risky" });
      expect(w.warning.lines[1]).toBe("Withdraw less.");
      expect(w.testIds.blocked).toBe("withdraw-blocked");
    } finally {
      vi.useRealTimers();
    }
  });
});
