import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGuardView } from "@/lib/guardView";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => ({ wallet: { provider: {} }, walletReady: true }), WalletBar: () => null }));
vi.mock("./useEstimate", () => ({ useEstimate: () => ({ kind: "reading" }), useActiveEstimate: () => ({ kind: "reading" }) }));
const sendRevoke = vi.fn();
const sendSetup = vi.fn();
vi.mock("@/lib/flows", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  signPermit: async () => ({}),
  signManagers: async () => ({}),
  checkWallet: async () => ({ ok: true }),
  sendRevoke: (...a: unknown[]) => sendRevoke(...a),
  sendSetup: (...a: unknown[]) => sendSetup(...a),
}));

const { GuardPanel } = await import("./GuardPanel");

const T0 = 1_800_000_000_000;
const body = (over: Record<string, unknown> = {}) => ({
  address: "0x3C44CdDdB6a900fa2b585dd299e03d12FA4293BC", mode: "mainnet", hasLoan: true, healthFactor: "1.30", healthFactorWad: "1300000000000000000", chainId: 8453,
  guard: "0x7679D40aA37eB000AAbAED470DB7ba59334Fd594", spoke: "0x17905Db0e4A3514467539956c084180616AE7B8D",
  giver: "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08", taker: "0x8481204E528735aF2F3391AD98f36E757A56D695", usdcToken: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913",
  rule: { active: true, trigger: "1.15", target: "1.25", stockReserveId: 5, stockSymbol: "NVDAc" },
  approvals: { giver: true, taker: true }, allowanceLeft: "1000000000", supplied: "1000000000", minSlice: "2617949", debtUnits: "1000000000",
  holdings: [{ reserveId: 5, symbol: "NVDAc", decimals: 8, supplied: "1000000000", underlying: "0xb20000000000000000000078ee7ce2fE4908108C" }],
  status: { kind: "on" },
  limits: { minTriggerWad: "1130000000000000000", maxTriggerWad: "1360000000000000000", minTargetGapWad: "60000000000000000", maxTargetWad: "1610000000000000000" },
  ...over,
});
const OFF = { rule: { active: false, trigger: "0.00", target: "0.00", stockReserveId: 0, stockSymbol: "AAPLc" }, status: { kind: "off" } };

/** What the page server answers for the guard: a body, "fail", or "hang" for no answer. */
let answer: Record<string, unknown> | "fail" | "hang";
let visibility = "visible";
let onVisibility: () => void = () => {};
const reads = () => vi.mocked(fetch).mock.calls.length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  answer = body();
  visibility = "visible";
  refresh.mockReset();
  sendRevoke.mockReset().mockResolvedValue("0x1");
  sendSetup.mockReset().mockResolvedValue("0x1");
  vi.stubGlobal("document", {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_: string, f: () => void) => (onVisibility = f),
    removeEventListener: () => (onVisibility = () => {}),
    getElementById: () => null,
  });
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    expect(url).toBe(`/api/guard/${body().address}`);
    if (answer === "hang") return new Promise(() => {});
    return Promise.resolve(answer === "fail" ? new Response("{}", { status: 503 }) : new Response(JSON.stringify(answer)));
  }));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Panel = ReturnType<typeof mount>;
const open = (first = body()): Panel => mount(GuardPanel, { view: parseGuardView(first), readAt: T0, suffix: "0x", limitsText: "", feePercent: "0.1" });
/** Lets `ms` pass, then everything that is already answered arrive. */
async function pass(p: Panel, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  for (let i = 0; i < 5; i++) {
    await vi.advanceTimersByTimeAsync(0);
    await p.settle();
  }
}
function text(node: ReactNode): string {
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(text).join("");
  if (typeof node === "object" && node !== null && "props" in node) return text((node.props as { children?: ReactNode }).children);
  return "";
}
function testId(p: Panel, id: string): string | null {
  try {
    return text(find(p.tree(), (x) => x["data-testid"] === id).props.children);
  } catch {
    return null;
  }
}
const pressed = (p: Panel, label: string) => find(p.tree(), (x) => x["aria-pressed"] !== undefined && x.children === label).props["aria-pressed"];
const button = (p: Panel, label: string) => find(p.tree(), (x) => typeof x.onClick === "function" && x.children === label).props as { onClick: () => void };
const flowPanel = (p: Panel) => find(p.tree(), (x) => x.actions !== undefined).props as unknown as { actions: Record<string, () => Promise<void>>; canAct: boolean; flow: { phase: string } };
async function turnOff(p: Panel) {
  button(p, "Turn guard off").onClick();
  await p.settle();
  void flowPanel(p).actions.turnOff!();
  await pass(p, 0);
}

describe("an open loan tab", () => {
  it("shows what changed on the chain without a reload, and never reloads the page itself", async () => {
    const p = open();
    expect(testId(p, "guard-word")).toBe("Guard on");
    answer = body({ status: { kind: "approvalsRemoved" }, approvals: { giver: false, taker: true } });
    await pass(p, 61_000);
    expect(testId(p, "guard-word")).toBe("Guard cannot act");
    expect(refresh).not.toHaveBeenCalled();
  });
  it("never keeps Guard on when the guard cannot be read again, and comes back when it can", async () => {
    const p = open();
    answer = "fail";
    await pass(p, 61_000);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    expect(pressed(p, "On")).toBe(false);
    expect(pressed(p, "Off")).toBe(false);
    expect(testId(p, "guard-plate")).toBe("Not current");
    expect(testId(p, "guard-banner")).toContain("The guard's state is not known now");
    answer = body();
    await pass(p, 31_000);
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(testId(p, "guard-banner")).toBeNull();
  });
  it("reads nothing while hidden and reads at once when it returns", async () => {
    const p = open();
    visibility = "hidden";
    onVisibility();
    await pass(p, 3_600_000);
    expect(reads()).toBe(0);
    visibility = "visible";
    answer = "hang";
    onVisibility();
    await pass(p, 0);
    expect(reads()).toBe(1);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
  });
  it("a read never resets a form that is being filled in, nor hides an open wallet step", async () => {
    const p = open();
    button(p, "Change rule").onClick();
    await p.settle();
    const form = () => find(p.tree(), (x) => x.onRuleDraft !== undefined).props as unknown as { onRuleDraft: (d: object) => void; ruleDraft: object; flow: { phase: string } };
    form().onRuleDraft({ trigger: 121, target: 140 });
    await pass(p, 61_000);
    expect(form()).toMatchObject({ ruleDraft: { trigger: 121, target: 140 }, flow: { phase: "form" } });
    answer = "fail";
    await pass(p, 61_000);
    expect(form()).toMatchObject({ ruleDraft: { trigger: 121, target: 140 }, flow: { phase: "form" } });
  });
  it("a loan that lost its debt while the tab was open is never shown as healthy", async () => {
    const p = open();
    answer = body({ hasLoan: false, healthFactor: null, healthFactorWad: null, debtUnits: "0" });
    await pass(p, 61_000);
    expect(testId(p, "guard-plate")).toBe("No debt");
    expect(testId(p, "loan-changed")).toBe("This loan has no debt now. Reload the page to see what changed.");
  });
});

describe("after a turn-off", () => {
  it.each(["hang", "fail"] as const)("when the next read is late or fails (%s), Guard on never shows", async (a) => {
    const p = open();
    answer = a;
    await turnOff(p);
    expect(sendRevoke).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      expect(testId(p, "guard-word")).toBe("Guard state not known");
      expect(testId(p, "guard-message")).toBe("The turn-off went through. This page has not read the guard again yet.");
      await pass(p, 6_000);
    }
  });
  it("a first read from a node that is behind does not bring Guard on back", async () => {
    const p = open();
    await turnOff(p);
    await pass(p, 10_000);
    expect(reads()).toBeGreaterThan(1);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    answer = body(OFF);
    await pass(p, 5_000);
    expect(testId(p, "guard-word")).toBe("Guard off");
    expect(testId(p, "guard-message")).toBe("The guard is off.");
  });
  it("the cancel button does not say Keep guard on while the state is not known", async () => {
    const p = open();
    answer = "fail";
    await pass(p, 61_000);
    button(p, "Turn guard off").onClick();
    await p.settle();
    expect(flowPanel(p).canAct).toBe(false);
  });
});
