import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const balances = vi.hoisted(() => ({ usdc: 1_234_567n as bigint, stock: 1_921_362n as bigint }));
vi.mock("@/lib/flows", () => ({
  SENT_FAILED_TEXT: "The transaction failed on Base. Nothing changed.",
  describeFailure: (e: unknown) => ({ kind: "failed", text: String(e) }),
  sendRepay: vi.fn(),
  sendSupply: vi.fn(),
  sendWithdraw: vi.fn(),
  usdcBalance: vi.fn(async () => balances.usdc),
  tokenBalance: vi.fn(async () => balances.stock),
}));

const { MoneyPanel } = await import("./MoneyPanel");

const holdings = [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: 1_921_362n, underlying: "0x0000000000000000000000000000000000000005" }];
const withDebt = { address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", chainId: 8453, holdings, rule: { active: false }, debtUnits: 5_000_000_000n, healthFactor: null } as unknown as GuardView;
const noDebt = { ...withDebt, debtUnits: 0n } as unknown as GuardView;

type Btn = { onClick: () => void; disabled?: boolean; "aria-label": string; children: unknown };
const mountTab = (view: GuardView, tab: "repay" | "withdraw" | "supply") =>
  mount(MoneyPanel, { view, wallet: {} as never, walletReady: true, tab, onTab: vi.fn(), onChanged: vi.fn(), readNow: async () => view });
const maxBtn = (p: ReturnType<typeof mountTab>) => find(p.tree(), (props, t) => t === "button" && props["data-testid"] === "money-max").props as unknown as Btn;
const hasMax = (p: ReturnType<typeof mountTab>) => {
  try {
    maxBtn(p);
    return true;
  } catch {
    return false;
  }
};
const amountValue = (p: ReturnType<typeof mountTab>) => (find(p.tree(), (props) => props.id === "money-amount").props as { value: string }).value;

describe("Max on the loan page tabs", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true }))));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    balances.usdc = 1_234_567n;
    balances.stock = 1_921_362n;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("Repay: Max is the lower of the debt and the wallet's USDC; here the wallet's 1.234567", async () => {
    const p = mountTab(withDebt, "repay");
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 1.234567 USDC");
    maxBtn(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("1.234567");
  });
  it("Repay: Max is the whole debt when the wallet holds more", async () => {
    balances.usdc = 10n ** 12n;
    const p = mountTab(withDebt, "repay");
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 5000 USDC");
    maxBtn(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("5000");
  });
  it("Repay: Max is off with no USDC in the wallet, and while the balance is unknown", async () => {
    const unknown = mountTab(withDebt, "repay");
    expect(maxBtn(unknown).disabled).toBe(true);
    balances.usdc = 0n;
    const p = mountTab(withDebt, "repay");
    await p.settle();
    expect(maxBtn(p).disabled).toBe(true);
  });
  it("Withdraw: with no debt, Max is all the stock supplied, exact", async () => {
    const p = mountTab(noDebt, "withdraw");
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 0.01921362 NVDAc");
    maxBtn(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("0.01921362");
  });
  it("Withdraw: with a debt there is no Max, because the most allowed figure is not a read the server gives", async () => {
    const p = mountTab(withDebt, "withdraw");
    await p.settle();
    expect(hasMax(p)).toBe(false);
  });
  it("Deposit: Max is the wallet's whole balance of the selected stock, exact", async () => {
    const p = mountTab(withDebt, "supply");
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 0.01921362 NVDAc");
    maxBtn(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("0.01921362");
  });
  it("Deposit: Max is off with a zero stock balance", async () => {
    balances.stock = 0n;
    const p = mountTab(withDebt, "supply");
    await p.settle();
    expect(maxBtn(p).disabled).toBe(true);
  });
  it("the old names are gone", async () => {
    const p = mountTab(withDebt, "repay");
    await p.settle();
    expect(JSON.stringify(maxBtn(p))).not.toMatch(/Repay the rest|deposited/);
  });
});

describe("Max after a send: never the old balance", () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ now: "1.50", after: "1.50", allowed: true }))));
    const kept = new Map<string, string>();
    vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    balances.usdc = 1_234_567n;
    balances.stock = 1_921_362n;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const submit = (p: ReturnType<typeof mountTab>) => find(p.tree(), (props, t) => t === "button" && String(props.className ?? "").includes("t-cta-btn")).props as unknown as Btn;

  it("Deposit: after the deposit is sent, Max shows the new balance or is off, never the old one", async () => {
    const p = mountTab(withDebt, "supply");
    await p.settle();
    maxBtn(p).onClick();
    await p.settle();
    balances.stock = 0n; // the deposit took the whole balance
    submit(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("");
    expect(maxBtn(p).disabled).toBe(true);
    expect(maxBtn(p)["aria-label"]).not.toContain("0.01921362");
  });
  it("Deposit: while the new balance is being read, Max is off", async () => {
    const p = mountTab(withDebt, "supply");
    await p.settle();
    maxBtn(p).onClick();
    await p.settle();
    let release: (v: bigint) => void = () => {};
    const flows = await import("@/lib/flows");
    vi.mocked(flows.tokenBalance).mockImplementationOnce(() => new Promise<bigint>((r) => (release = r)));
    balances.stock = 500_000n;
    submit(p).onClick();
    await p.settle();
    expect(maxBtn(p).disabled).toBe(true);
    release(500_000n);
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 0.005 NVDAc");
  });
  it("Repay: after the repay is sent, Max shows the new USDC balance, never the old one", async () => {
    const p = mountTab(withDebt, "repay");
    await p.settle();
    maxBtn(p).onClick();
    await p.settle();
    const flows = await import("@/lib/flows");
    vi.mocked(flows.sendRepay).mockImplementationOnce(async () => {
      balances.usdc = 34_567n; // the repay spent most of the wallet's USDC
      return "0x" as never;
    });
    submit(p).onClick();
    await p.settle();
    expect(maxBtn(p)["aria-label"]).not.toContain("1.234567");
    expect(maxBtn(p).disabled === true || maxBtn(p)["aria-label"] === "Use all 0.034567 USDC").toBe(true);
  });
  it("Max is exact for a token with 18 decimals", async () => {
    balances.stock = 1_234_567_890_123_456_789n;
    const big18 = { ...withDebt, holdings: [{ reserveId: 5, symbol: "WETHc", decimals: 18, supplied: 5n, underlying: "0x0000000000000000000000000000000000000005" }] } as unknown as GuardView;
    const p = mountTab(big18, "supply");
    await p.settle();
    expect(maxBtn(p)["aria-label"]).toBe("Use all 1.234567890123456789 WETHc");
    maxBtn(p).onClick();
    await p.settle();
    expect(amountValue(p)).toBe("1.234567890123456789");
  });
});
