import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseGuardView } from "@/lib/guardView";
import { writeKept } from "@/lib/kept";
import { find, mount } from "../../hookHarness";

vi.mock("react", async (importOriginal) => (await import("../../hookHarness")).reactWithRuntime(await importOriginal<object>()));
const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));
// The site's wallet as the panel sees it; a test can disconnect it.
const site = vi.hoisted(() => ({ now: { wallet: { provider: {} } as object | null, walletReady: true, isOwner: true } }));
vi.mock("../../WalletConnection", () => ({ useWalletConnection: () => site.now, WalletBar: () => null }));
vi.mock("./useEstimate", () => ({ useEstimate: () => ({ kind: "reading" }), useActiveEstimate: () => ({ kind: "reading" }) }));
const sendRevoke = vi.fn();
const sendSetup = vi.fn();
const sendSetRule = vi.fn();
vi.mock("@/lib/flows", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  signPermit: async () => ({}),
  signManagers: async () => ({}),
  checkWallet: async () => ({ ok: true }),
  sendRevoke: (...a: unknown[]) => sendRevoke(...a),
  sendSetRule: (...a: unknown[]) => sendSetRule(...a),
  sendSetup: (...a: unknown[]) => sendSetup(...a),
}));

const { ResultUnknownError } = await import("@/lib/flows");
const { GuardPanel } = await import("./GuardPanel");

const T0 = 1_800_000_000_000;
const body = (over: Record<string, unknown> = {}) => ({
  block: 100,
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
/** What the page does when the browser says focus, pageshow or online. */
const signs: Record<string, () => void> = {};
const isCheck = (url: unknown) => String(url).endsWith("/check");
/** Full guard reads; the small 5 s checks are counted apart. */
const reads = () => vi.mocked(fetch).mock.calls.filter(([url]) => !isCheck(url)).length;
const checks = () => vi.mocked(fetch).mock.calls.filter(([url]) => isCheck(url)).length;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  answer = body();
  site.now = { wallet: { provider: {} }, walletReady: true, isOwner: true };
  visibility = "visible";
  refresh.mockReset();
  sendRevoke.mockReset().mockResolvedValue("0x1");
  sendSetup.mockReset().mockResolvedValue("0x1");
  sendSetRule.mockReset().mockResolvedValue("0x1");
  vi.stubGlobal("document", {
    get visibilityState() {
      return visibility;
    },
    addEventListener: (_: string, f: () => void) => (onVisibility = f),
    removeEventListener: () => (onVisibility = () => {}),
    getElementById: () => null,
  });
  const kept = new Map<string, string>();
  vi.stubGlobal("sessionStorage", { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
  vi.stubGlobal("window", { addEventListener: (e: string, f: () => void) => (signs[e] = f), removeEventListener: (e: string) => delete signs[e] });
  vi.stubGlobal("fetch", vi.fn((url: string) => {
    expect(url).toMatch(/^\/api\/guard\/0x[0-9a-fA-F]{40}(\/check)?$/);
    if (answer === "hang") return new Promise(() => {});
    if (answer === "fail") return Promise.resolve(new Response("{}", { status: 503 }));
    // The check reads the same chain as the full read: its position, at its block.
    const { block, hasLoan, healthFactorWad, debtUnits } = answer;
    return Promise.resolve(new Response(JSON.stringify(isCheck(url) ? { block, hasLoan, healthFactorWad, debtUnits } : answer)));
  }));
});
afterEach(() => {
  for (const p of panels.splice(0)) p.unmount();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

type Panel = ReturnType<typeof mount>;
const panels: Panel[] = [];
/** A page that the browser shows before it read the guard itself. */
const arrive = (first = body(), more: object = {}): Panel => {
  const p = mount(GuardPanel, { ...more, view: parseGuardView(first), readAt: T0, suffix: "0x", payLines: [], feePercent: "0.1" });
  panels.push(p);
  return p;
};
/** An open page whose own first read says the same as the page that it came with. */
async function open(first = body(), more: object = {}): Promise<Panel> {
  const now = answer;
  answer = first;
  const p = arrive(first, more);
  await pass(p, 0);
  answer = now;
  vi.mocked(fetch).mockClear();
  return p;
}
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
const disabled = (p: Panel, label: string) => find(p.tree(), (x) => typeof x.onClick === "function" && x.children === label).props.disabled;
const flowPanel = (p: Panel) => find(p.tree(), (x) => x.actions !== undefined).props as unknown as { actions: Record<string, () => Promise<void>>; canAct: boolean; flow: { phase: string } };
async function turnOff(p: Panel) {
  button(p, "Turn guard off").onClick();
  await p.settle();
  void flowPanel(p).actions.turnOff!();
  await pass(p, 0);
}

describe("a claim needs a read by this page", () => {
  it("a page that the browser kept never says Guard on before it read the guard itself", async () => {
    answer = "hang";
    const p = arrive();
    for (const ms of [0, 5_000, 30_000]) {
      await pass(p, ms);
      expect(reads()).toBe(1);
      expect(testId(p, "guard-word")).toBe("Checking the guard");
      expect(testId(p, "guard-plate")).toBe("Checking");
      expect(pressed(p, "On")).toBe(false);
      expect(pressed(p, "Off")).toBe(false);
    }
    await pass(p, 10_000);
    // The read that never answers fails at 40 s: still checking, quietly. Two minutes with no good read end it.
    expect(testId(p, "guard-word")).toBe("Checking the guard");
    await pass(p, 150_000);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
  });
  it("an off rule is not claimed either", async () => {
    answer = "hang";
    expect(testId(arrive(body(OFF)), "guard-word")).toBe("Checking the guard");
  });
  it("the first read of this page decides, at once", async () => {
    answer = body(OFF);
    const p = arrive();
    await pass(p, 0);
    expect(testId(p, "guard-word")).toBe("Guard off");
  });
  it("eight hours pass with no event: any drawing of the page, and at most 5 s without one, ends the claim", async () => {
    const p = await open();
    answer = "hang";
    vi.setSystemTime(T0 + 8 * 3_600_000);
    p.render();
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    const q = await open();
    vi.setSystemTime(T0 + 16 * 3_600_000);
    await pass(q, 5_000);
    expect(testId(q, "guard-word")).toBe("Guard state not known");
  });
  it.each(["focus", "pageshow", "online"])("the browser's %s reads the guard at once", async (sign) => {
    const p = await open();
    await pass(p, 10_000);
    signs[sign]!();
    expect(reads()).toBe(1);
    signs[sign]!();
    await pass(p, 1_000);
    expect(reads()).toBe(1);
  });
});

describe("an open loan tab", () => {
  it("shows what changed on the chain without a reload, and never reloads the page itself", async () => {
    const p = await open();
    expect(testId(p, "guard-word")).toBe("Guard on");
    answer = body({ status: { kind: "approvalsRemoved" }, approvals: { giver: false, taker: true } });
    await pass(p, 61_000);
    expect(testId(p, "guard-word")).toBe("Guard cannot act");
    expect(refresh).not.toHaveBeenCalled();
  });
  it("when the guard cannot be read, it stays quiet at first, then says it is updating, then warns after two minutes, and comes back when it can", async () => {
    const p = await open();
    answer = "fail";
    await pass(p, 61_000);
    // The first failed read (polls are a minute apart): the last good state as it was, no banner, no line, nothing may be turned on.
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(testId(p, "guard-banner")).toBeNull();
    expect(testId(p, "guard-updating")).toBeNull();
    expect(disabled(p, "On")).toBe(true);
    await pass(p, 35_000);
    // 30 s after the first FAILED read: the quiet line, counting from the last good read.
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(testId(p, "guard-updating")).toMatch(/^Updating\. Last checked 9\d seconds ago\.$/);
    await pass(p, 90_000);
    // Two minutes after the first failed read: one plain warning, the state is no longer shown as the guard's.
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    expect(pressed(p, "On")).toBe(false);
    expect(pressed(p, "Off")).toBe(false);
    expect(testId(p, "guard-plate")).toBe("Not current");
    expect(testId(p, "guard-banner")).toContain("We cannot check your guard right now. This page may be out of date. Try again in a minute.");
    expect(testId(p, "guard-banner")).not.toMatch(/UTC|last read was/);
    expect(testId(p, "guard-updating")).toBeNull();
    answer = body();
    await pass(p, 31_000);
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(testId(p, "guard-banner")).toBeNull();
    expect(testId(p, "guard-updating")).toBeNull();
  });
  it("reads nothing while hidden and reads at once when it returns", async () => {
    const p = await open();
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
    const p = await open();
    button(p, "Change settings").onClick();
    await p.settle();
    const form = () => find(p.tree(), (x) => x.onRuleDraft !== undefined).props as unknown as { onRuleDraft: (d: object) => void; ruleDraft: object; flow: { phase: string } };
    form().onRuleDraft({ trigger: 121, target: 140 });
    await pass(p, 61_000);
    expect(form()).toMatchObject({ ruleDraft: { trigger: 121, target: 140 }, flow: { phase: "form" } });
    answer = "fail";
    await pass(p, 61_000);
    expect(form()).toMatchObject({ ruleDraft: { trigger: 121, target: 140 }, flow: { phase: "form" } });
  });
  it("a loan that lost its debt while the tab was open is never shown as healthy, and the page reads the loan again by itself", async () => {
    const p = await open();
    answer = body({ block: 101, hasLoan: false, healthFactor: null, healthFactorWad: null, debtUnits: "0" });
    await pass(p, 61_000);
    expect(testId(p, "guard-plate")).toBe("No debt");
    expect(testId(p, "loan-changed")).toBeNull();
    expect(text(p.tree())).not.toContain("Reload the page");
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

describe("a rescue while the tab is open", () => {
  // A guarded loan with debt in a visible tab: a small check every 5 s, a full read once a minute or when the check shows a move.
  const due = () => body({ healthFactor: "1.10", healthFactorWad: "1100000000000000000", debtUnits: "610002" });
  // The guard's answer after the rescue, all at one block: less debt, the new health factor, less guard limit left.
  const rescued = () => body({ block: 105, healthFactor: "1.26", healthFactorWad: "1260000000000000000", debtUnits: "60000", allowanceLeft: "386307" });

  it("the new health factor shows within one poll of about 5 s, and the page reads the loan and its receipts again by itself", async () => {
    const p = await open(due());
    expect(testId(p, "health-factor")).toBe("1.10");
    answer = rescued();
    await pass(p, 5_000);
    expect(testId(p, "health-factor")).toBe("1.26");
    expect(refresh).toHaveBeenCalledTimes(1);
    // The next read with the same position does not read the loan again.
    await pass(p, 61_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
  it("a guarded loan with debt: one small check every 5 s, a full read once a minute, and interest alone never starts one", async () => {
    const p = await open(due());
    for (let i = 1; i <= 11; i++) {
      // Interest: the debt grows a little at each block; less than 1 part in 10,000 is not a move.
      answer = body({ ...due(), block: 100 + i, debtUnits: String(610002 + i) });
      await pass(p, 5_000);
    }
    expect(checks()).toBe(11);
    expect(reads()).toBe(0);
    await pass(p, 5_000);
    expect(reads()).toBe(1);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("no checks for a loan the guard does not watch (guard off), nor while the tab is hidden", async () => {
    const off = await open(body(OFF));
    await pass(off, 30_000);
    expect(checks()).toBe(0);
    off.unmount();
    panels.splice(panels.indexOf(off), 1);
    const p = await open(due());
    visibility = "hidden";
    onVisibility();
    await pass(p, 600_000);
    expect(checks() + reads()).toBe(0);
  });
  it("a check from a block that is not newer than the shown read changes nothing", async () => {
    const p = await open(due());
    answer = body({ ...rescued(), block: 100 });
    await pass(p, 5_000);
    expect(reads()).toBe(0);
    expect(testId(p, "health-factor")).toBe("1.10");
  });
  it("a read that changes only the guard's own state never reads the loan again", async () => {
    const p = await open(due());
    answer = body({ ...due(), block: 101, status: { kind: "approvalsRemoved" }, approvals: { giver: false, taker: true } });
    await pass(p, 5_000);
    expect(refresh).not.toHaveBeenCalled();
  });
  it("the first render's protect check is never shown beside a newer position", async () => {
    const p = await open(due(), { protect: { line: "Protect line", runs: false } });
    expect(text(p.tree())).toContain("Protect line");
    answer = rescued();
    await pass(p, 5_000);
    expect(text(p.tree())).not.toContain("Protect line");
  });
  it("an answer that does not name its block gives no verdict: the last good view stays, never a mix", async () => {
    const p = await open(due());
    const { block: _, ...noBlock } = body({ healthFactor: "1.32", healthFactorWad: "1320000000000000000", status: { kind: "notEnoughStock" } });
    answer = noBlock;
    await pass(p, 61_000);
    expect(testId(p, "health-factor")).toBe("1.10");
    expect(testId(p, "guard-plate")).not.toBe("Not enough stock");
    expect(testId(p, "guard-word")).not.toBe("Guard cannot act");
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe("after a turn-off", () => {
  it.each(["hang", "fail"] as const)("when the next read is late or fails (%s), Guard on never shows", async (a) => {
    const p = await open();
    answer = a;
    await turnOff(p);
    expect(sendRevoke).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 20; i++) {
      expect(testId(p, "guard-word")).toBe("Guard state not known");
      expect(testId(p, "guard-message")).toBe("Your turn-off went through. This page has not read the guard again yet.");
      await pass(p, 6_000);
    }
  });
  it("a first read from a node that is behind does not bring Guard on back", async () => {
    const p = await open();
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
    const p = await open();
    answer = "fail";
    await pass(p, 61_000);
    button(p, "Turn guard off").onClick();
    await p.settle();
    expect(flowPanel(p).canAct).toBe(false);
  });
});

describe("a transaction that was sent but whose result is not known", () => {
  const HASH = `0x${"ab".repeat(32)}` as const;
  const unknown = () => new ResultUnknownError({ hash: HASH, step: "main" });
  const notice = (p: Panel) => find(p.tree(), (x) => x.sent !== undefined).props as unknown as { sent: { hash: string }; what: string; onKnown: (r: "success" | "failed") => void; onUnlock: (checked: boolean) => void; twice: string | null; readAgain: () => Promise<string> };
  const hasNotice = (p: Panel) => {
    try {
      return notice(p) !== undefined;
    } catch {
      return false;
    }
  };

  it("turn-off: not a failure, no Keep guard on, the transaction stays on the screen, and the guard is read until it is known", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    expect(notice(p)).toMatchObject({ sent: { hash: HASH }, what: "The transaction to turn off the guard" });
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    expect(() => flowPanel(p)).toThrow();
    const before = reads();
    await pass(p, 21_000);
    expect(reads()).toBeGreaterThan(before + 2);
    // It was mined: a read shows the guard off, so the result is known.
    answer = body(OFF);
    await pass(p, 6_000);
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-word")).toBe("Guard off");
    expect(testId(p, "guard-message")).toBe("The guard is off.");
  });
  it("turn-off: nothing more can be sent, also when a later read still shows the guard on", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    await pass(p, 90_000);
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(hasNotice(p)).toBe(true);
    for (const label of ["Turn guard off", "Change settings", "On", "Off"]) {
      expect(disabled(p, label)).toBe(true);
      button(p, label).onClick();
      await p.settle();
      expect(() => flowPanel(p)).toThrow();
    }
    expect(sendRevoke).toHaveBeenCalledTimes(1);
  });
  it.each([
    ["a banner's top-up", { status: { kind: "stopped" } }, "Turn guard on"],
    ["a banner's turn-off", { status: { kind: "approvalsRemoved" } }, "Fix the guard"],
  ])("turn-off: %s is locked too", async (_, over, label) => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    answer = body(over);
    await pass(p, 90_000);
    expect(disabled(p, label)).toBe(true);
    button(p, label).onClick();
    await p.settle();
    expect(() => flowPanel(p)).toThrow();
  });
  it("turn-off: checked again with no result, the page unlocks and says so", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    await pass(p, 90_000);
    expect(await notice(p).readAgain()).toBe("read");
    notice(p).onUnlock(true);
    await p.settle();
    expect(hasNotice(p)).toBe(false);
    expect(disabled(p, "Turn guard off")).toBe(false);
    expect(testId(p, "guard-message")).toBe("We couldn't find a result for that transaction, so you can send again. If the first one still goes through, both will count.");
  });
  it("turn-off: checked again, a read that shows the guard off is the result; a read that fails is not", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    answer = "fail";
    await turnOff(p);
    expect(await notice(p).readAgain()).toBe("failed");
    answer = body(OFF);
    expect(await notice(p).readAgain()).toBe("known");
    await p.settle();
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-message")).toBe("The guard is off.");
  });
  it("a wallet prompt that hangs has a way out: the result is not known, and a late rejection takes that back", async () => {
    let reject: (e: Error) => void = () => {};
    sendRevoke.mockReturnValue(new Promise((_, r) => (reject = r)));
    const p = await open();
    await turnOff(p);
    (flowPanel(p) as unknown as { onStop: () => void }).onStop();
    await p.settle();
    expect(() => flowPanel(p)).toThrow();
    expect(notice(p)).toMatchObject({ sent: { hash: null }, twice: null });
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    reject(Object.assign(new Error("no"), { code: 4001 }));
    await pass(p, 0);
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-word")).toBe("Guard on");
  });
  it("a disconnect while the wallet prompt is open: the late hash still locks the page, and a connect again sends nothing", async () => {
    let reject: (e: Error) => void = () => {};
    sendRevoke.mockReturnValue(new Promise((_, r) => (reject = r)));
    const p = await open();
    await turnOff(p);
    site.now = { wallet: null, walletReady: false, isOwner: false };
    await pass(p, 1_000);
    reject(unknown());
    await pass(p, 0);
    expect(notice(p)).toMatchObject({ sent: { hash: HASH }, what: "The transaction to turn off the guard" });
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    site.now = { wallet: { provider: {} }, walletReady: true, isOwner: true };
    await pass(p, 6_000);
    expect(hasNotice(p)).toBe(true);
    for (const label of ["Turn guard off", "Change settings"]) {
      expect(disabled(p, label)).toBe(true);
      button(p, label).onClick();
      await p.settle();
    }
    expect(sendRevoke).toHaveBeenCalledTimes(1);
  });
  it("a turn-off that the user stopped waiting for is not sent when its signature comes late", async () => {
    let signed: () => void = () => {};
    sendRevoke.mockImplementation(async (w: { provider: { request: (a: object) => Promise<unknown> } }) => {
      await new Promise<void>((r) => (signed = r));
      await w.provider.request({ method: "eth_sendTransaction" });
    });
    const p = await open();
    await turnOff(p);
    (flowPanel(p) as unknown as { onStop: () => void }).onStop();
    await p.settle();
    signed();
    await pass(p, 0);
    expect(hasNotice(p)).toBe(false);
    expect(() => flowPanel(p)).toThrow();
    expect(testId(p, "guard-word")).toBe("Guard on");
  });
  it("the late rejection of a stopped turn-off leaves a newer lock alone", async () => {
    let reject: (e: Error) => void = () => {};
    sendRevoke.mockReturnValueOnce(new Promise((_, r) => (reject = r))).mockReturnValue(new Promise(() => {}));
    const p = await open();
    for (let i = 0; i < 2; i++) {
      await turnOff(p);
      (flowPanel(p) as unknown as { onStop: () => void }).onStop();
      await p.settle();
      if (i === 0) notice(p).onUnlock(false);
      await p.settle();
    }
    reject(Object.assign(new Error("no"), { code: 4001 }));
    await pass(p, 0);
    expect(hasNotice(p)).toBe(true);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
  });
  it("the late rejection of an older stopped turn-off never takes back the mark of a newer turn-off that went through", async () => {
    let reject: (e: Error) => void = () => {};
    sendRevoke.mockReturnValueOnce(new Promise((_, r) => (reject = r))).mockResolvedValue("0x2");
    const p = await open();
    await turnOff(p);
    (flowPanel(p) as unknown as { onStop: () => void }).onStop();
    await p.settle();
    notice(p).onUnlock(false);
    await p.settle();
    await turnOff(p);
    await pass(p, 0);
    expect(testId(p, "guard-word")).not.toBe("Guard on");
    reject(Object.assign(new Error("no"), { code: 4001 }));
    await pass(p, 0);
    expect(testId(p, "guard-word")).not.toBe("Guard on");
  });
  it("a clock that goes back 20 s after a turn-off never shows the old Guard on; a minute later the chain is believed", async () => {
    const p = await open();
    await pass(p, 30_000);
    await turnOff(p);
    answer = "fail";
    vi.setSystemTime(Date.now() - 20_000);
    p.render();
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    await pass(p, 1_000);
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    answer = body();
    await pass(p, 130_000);
    expect(testId(p, "guard-word")).toBe("Guard on");
  });
  it("a clock that was set back after an unknown turn-off: a read that shows the guard off is still the result", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    vi.setSystemTime(T0 - 8 * 3_600_000);
    answer = body(OFF);
    await pass(p, 11_000);
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-word")).toBe("Guard off");
  });
  it("a Change rule that ends well never takes the turn-off's notice away", async () => {
    let ruleDone: (h: string) => void = () => {};
    sendSetRule.mockReturnValue(new Promise((r) => (ruleDone = r)));
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    button(p, "Change settings").onClick();
    await p.settle();
    void flowPanel(p).actions.changeRule!();
    await p.settle();
    button(p, "Off").onClick();
    await p.settle();
    void flowPanel(p).actions.turnOff!();
    await pass(p, 0);
    expect(hasNotice(p)).toBe(true);
    ruleDone("0x1");
    await pass(p, 0);
    expect(notice(p)).toMatchObject({ what: "The transaction to turn off the guard" });
    expect(disabled(p, "Off")).toBe(true);
  });
  it("turn-off: the receipt says that it went through", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    notice(p).onKnown("success");
    await p.settle();
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-message")).toBe("Your turn-off went through. This page has not read the guard again yet.");
  });
  it("turn-off: the receipt says that it failed, and the next read is believed again", async () => {
    sendRevoke.mockRejectedValue(unknown());
    const p = await open();
    await turnOff(p);
    notice(p).onKnown("failed");
    await pass(p, 6_000);
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-message")).toBe("The transaction failed on Base. Nothing changed.");
    expect(testId(p, "guard-word")).toBe("Guard on");
  });
  it("setup: not a failure, and a read that shows the guard on makes it known", async () => {
    const off = body({ ...OFF, rule: { ...OFF.rule, trigger: "1.15", target: "1.25" } });
    answer = off;
    sendSetup.mockRejectedValue(unknown());
    const p = await open(off);
    const start = find(p.tree(), (x) => x.onStart !== undefined).props as unknown as { onStart: () => Promise<void> };
    await start.onStart();
    await p.settle();
    for (const step of ["signFirst", "signSecond", "sendSetupTx"]) {
      await flowPanel(p).actions[step]!();
      await p.settle();
    }
    expect(notice(p).what).toBe("The transaction to turn on the guard");
    const locked = find(p.tree(), (x) => x.onStart !== undefined).props as unknown as { onStart: () => Promise<void>; canStart: boolean };
    expect(locked.canStart).toBe(false);
    await locked.onStart();
    await p.settle();
    expect(() => flowPanel(p)).toThrow();
    expect(testId(p, "guard-word")).toBe("Guard state not known");
    answer = body();
    await pass(p, 6_000);
    expect(hasNotice(p)).toBe(false);
    expect(testId(p, "guard-word")).toBe("Guard on");
    expect(testId(p, "guard-message")).toBe("The guard is on.");
  });
  describe("outlives the page (Health, then Back)", () => {
    /** Leaves the page and comes back: the browser shows the old page again. */
    async function back(p: Panel, first = body()) {
      p.unmount();
      const q = arrive(first);
      await pass(q, 0);
      return q;
    }
    it("an unknown turn-off: the notice and the lock stay, and Guard on never stands alone", async () => {
      sendRevoke.mockRejectedValue(unknown());
      const p = await open();
      await turnOff(p);
      const q = await back(p);
      expect(notice(q)).toMatchObject({ sent: { hash: HASH }, what: "The transaction to turn off the guard" });
      expect(testId(q, "guard-word")).toBe("Guard state not known");
      expect(disabled(q, "Turn guard off")).toBe(true);
      answer = body(OFF);
      await pass(q, 61_000);
      expect(hasNotice(q)).toBe(false);
      expect(testId(q, "guard-word")).toBe("Guard off");
      expect(testId(q, "guard-message")).toBe("The guard is off.");
      const again = await back(q, body(OFF));
      expect(hasNotice(again)).toBe(false);
    });
    it("a turn-off that went through: a node that is behind does not bring Guard on back", async () => {
      const p = await open();
      await turnOff(p);
      const q = await back(p);
      expect(testId(q, "guard-word")).toBe("Guard state not known");
      await pass(q, 70_000);
      expect(testId(q, "guard-word")).toBe("Guard on"); // a minute later the chain itself says so
      expect(hasNotice(q)).toBe(false);
    });
    it("a turn-off that is still on its way, and its result that comes to the page that was left", async () => {
      let mined: () => void = () => {};
      sendRevoke.mockImplementation(async (w: { onSent: (s: unknown) => void }) => {
        w.onSent({ hash: HASH, step: "main" });
        await new Promise<void>((r) => (mined = r));
        w.onSent(null);
        return HASH;
      });
      const p = await open();
      await turnOff(p);
      expect(hasNotice(p)).toBe(false); // this page still waits for the receipt, and says so in its step
      expect(testId(p, "guard-word")).toBe("Guard state not known");
      const q = await back(p);
      expect(notice(q)).toMatchObject({ sent: { hash: HASH } });
      mined();
      await pass(q, 0);
      expect(hasNotice(q)).toBe(false);
      expect(testId(q, "guard-word")).toBe("Guard state not known");
    });
    it("a turn-off that fails on the chain leaves nothing behind", async () => {
      sendRevoke.mockImplementation(async (w: { onSent: (s: unknown) => void }) => {
        w.onSent({ hash: HASH, step: "main" });
        w.onSent(null);
        throw new Error("The transaction failed on Base.");
      });
      const p = await open();
      await turnOff(p);
      expect(flowPanel(p).flow.phase).toBe("failed");
      await pass(p, 6_000);
      expect(testId(p, "guard-word")).toBe("Guard on");
      expect(hasNotice(p)).toBe(false);
    });
    it("a loan on another chain, or another loan, does not see it", async () => {
      sendRevoke.mockRejectedValue(unknown());
      const p = await open();
      await turnOff(p);
      expect(hasNotice(await back(p, body({ chainId: 1 })))).toBe(false);
      expect(hasNotice(await back(p, body({ address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" })))).toBe(false);
    });
    it("a browser that blocks storage keeps it while the tab is open", async () => {
      vi.stubGlobal("sessionStorage", { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); }, removeItem: () => { throw new Error("blocked"); } });
      sendRevoke.mockRejectedValue(unknown());
      const p = await open();
      await turnOff(p);
      const q = await back(p);
      expect(hasNotice(q)).toBe(true);
      notice(q).onUnlock(false);
      await q.settle();
      expect(hasNotice(q)).toBe(false);
      writeKept(`tutela:guard-change:8453:${body().address.toLowerCase()}`, null); // the next test starts with nothing
    });
  });
  it("after a failed turn-off the cancel button does not say Keep guard on", async () => {
    sendRevoke.mockRejectedValue(new Error("the wallet broke"));
    const p = await open();
    await turnOff(p);
    expect(flowPanel(p).flow.phase).toBe("failed");
    expect(flowPanel(p).canAct).toBe(false);
  });
});

describe("what protect would do now is never shown beside a guard that cannot act", () => {
  const plan = { protectPreview: { repay: "100000000", slice: "60000000", restToWallet: true } };
  const broken = { status: { kind: "approvalsRemoved" }, approvals: { giver: false, taker: true } };
  it("the frozen stock line", async () => {
    expect(testId(await open(body(plan)), "rest-to-wallet")).toContain("The guard can still repay the loan");
    const p = await open(body({ ...plan, ...broken }));
    expect(testId(p, "guard-word")).toBe("Guard cannot act");
    expect(testId(p, "rest-to-wallet")).toBeNull();
    expect(text(p.tree())).not.toContain("The guard can still repay the loan");
  });
  it.each([["the guard acts", {}, true], ["the guard cannot act", broken, false]] as const)("the line after a raised trigger, when %s", async (_, over, shown) => {
    const warning = {
      paused: false, asOf: "2026-11-26T17:00:00Z", pauseStart: "2026-11-27T01:00:00Z", pauseEnd: "2026-11-30T01:00:00Z",
      healthFactorNow: "1.30", healthFactorAtEstimate: null, stress: { percent: "20", window: "w", healthFactorStressed: "1.04" },
    };
    const p = await open(body(), { warning });
    (find(p.tree(), (x) => typeof x.onRaise === "function").props as unknown as { onRaise: (t: number, g: number) => void }).onRaise(135, 145);
    await p.settle();
    answer = body({ ...plan, ...over, rule: { active: true, trigger: "1.35", target: "1.45", stockReserveId: 5, stockSymbol: "NVDAc" } });
    void flowPanel(p).actions.changeRule!();
    await pass(p, 6_000);
    expect(testId(p, "guard-word")).toBe(shown ? "Guard on" : "Guard cannot act");
    expect(testId(p, "after-setrule") !== null).toBe(shown);
  });
  it.each([["runs", true], ["refuses", false]] as const)("the page server's protect check (%s)", async (_, runs) => {
    const protect = { line: "Protect line", runs };
    expect(text((await open(body(), { protect })).tree())).toContain("Protect line");
    // A refusal fits a guard that cannot act; "would run" does not.
    expect(text((await open(body(broken), { protect })).tree()).includes("Protect line")).toBe(!runs);
    // The state changed after the page server asked: its answer is old.
    const p = await open(body(), { protect });
    answer = body(OFF);
    await pass(p, 61_000);
    expect(text(p.tree())).not.toContain("Protect line");
  });
});

describe("a loan repaid in full while the guard is on", () => {
  const repaid = () => body({ healthFactor: "115792089237316195423570985008687907853269984665640564039457.58", healthFactorWad: (2n ** 256n - 1n).toString(), debtUnits: "0", hasLoan: false });
  it("the health factor reads No debt, and the page says the loan is repaid and the guard has nothing to do", async () => {
    answer = repaid();
    const p = await open(repaid());
    expect(testId(p, "health-factor")).toBe("No debt");
    expect(testId(p, "repaid-guard-on")).toBe("Your loan is repaid. You can leave the guard on: it has nothing to do until you borrow again.");
  });
  it("after a liquidation it never says repaid: it says a liquidator closed the loan, and the guard is still on", async () => {
    answer = repaid();
    const p = await open(repaid(), { liquidated: true });
    expect(testId(p, "health-factor")).toBe("No debt");
    expect(testId(p, "repaid-guard-on")).toBeNull();
    expect(testId(p, "liquidated-guard-on")).toBe("A liquidator closed this loan. The guard is still on.");
  });
  it("says nothing of the kind while there is debt", async () => {
    expect(testId(await open(body()), "repaid-guard-on")).toBeNull();
  });
});

describe("Turn on the guard under the Guard off plate", () => {
  const plateButton = (p: Panel) => {
    try {
      return find(p.tree(), (x) => x["data-testid"] === "plate-setup").props as { children: string; onClick: () => void };
    } catch {
      return null;
    }
  };
  it("shows for the connected owner while the guard is off, and takes them to the form", async () => {
    answer = body(OFF);
    const p = await open(body(OFF));
    const b = plateButton(p);
    expect(b?.children).toBe("Turn on the guard");
    const form = { scrollIntoView: vi.fn(), focus: vi.fn() };
    const getElementById = vi.fn(() => form);
    vi.stubGlobal("document", { ...document, getElementById });
    b?.onClick();
    expect(getElementById).toHaveBeenCalledWith("guard-setup");
    expect(form.scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });
    expect(form.focus).toHaveBeenCalledWith({ preventScroll: true });
  });
  it("does not show for a visitor who is not the owner", async () => {
    site.now = { wallet: null, walletReady: false, isOwner: false };
    answer = body(OFF);
    expect(plateButton(await open(body(OFF)))).toBeNull();
  });
  it("waits for the page's own read: while it says Checking the guard, the guard may still be on", () => {
    expect(plateButton(arrive(body(OFF)))).toBeNull();
  });
  it("does not show while the guard is on", async () => {
    expect(plateButton(await open(body()))).toBeNull();
  });
});

describe("the setup signing screens", () => {
  it("each step has a numbered heading that takes the focus, its own text and buttons, and no chips, fee paragraph or estimate", async () => {
    const off = body({ ...OFF, rule: { ...OFF.rule, trigger: "1.15", target: "1.25" } });
    answer = off;
    const focused: string[] = [];
    vi.stubGlobal("document", { visibilityState: "visible", addEventListener: () => {}, removeEventListener: () => {}, getElementById: (id: string) => ({ focus: () => focused.push(id) }) });
    const p = await open(off);
    await (find(p.tree(), (x) => x.onStart !== undefined).props as unknown as { onStart: () => Promise<void> }).onStart();
    await pass(p, 0);
    // The panel draws the flow panel as an element; draw it here to read what it shows.
    const shown = () => {
      const el = find(p.tree(), (x) => x.actions !== undefined) as unknown as { type: (q: unknown) => ReactNode; props: unknown };
      return el.type(el.props);
    };
    const id = (want: string) => {
      try {
        return text(find(shown(), (x) => x["data-testid"] === want).props.children);
      } catch {
        return null;
      }
    };
    const heading = () => id("sign-step");
    const all = () => text(shown());
    const has = (label: string) => find(shown(), (x) => typeof x.onClick === "function" && x.children === label);
    expect(heading()).toBe("Step 1 of 3: Let Aave's helper contracts act on your loan");
    expect(find(shown(), (x) => x["data-testid"] === "sign-step").props.tabIndex).toBe(-1);
    expect(focused).toContain("sign-step");
    expect(id("flow-text")).toBe("Two Aave contracts need your permission to repay your loan and withdraw your stock. They cannot borrow without a separate permission from you.");
    expect(id("flow-note")).toBe("Nothing moves when you sign, and there is no network fee. Your wallet will show Aave's contract.");
    expect(() => has("Sign in your wallet")).not.toThrow();
    expect(() => has("Back")).not.toThrow();
    for (const gone of ["Sign 1 of 2", "estimate", "below the market price", "Back to setup"]) expect(all(), gone).not.toContain(gone);
    expect(() => find(shown(), (x) => x.className === "t-chips")).toThrow();

    focused.length = 0;
    await flowPanel(p).actions.signFirst!();
    await pass(p, 0);
    expect(heading()).toBe("Step 2 of 3: Set the guard limit");
    expect(focused).toContain("sign-step");
    expect(id("flow-text")).toMatch(/^This lets the guard use up to [\d.]+ NVDAc to protect your loan\. Nothing moves when you sign, and there is no network fee\. Your wallet will show Aave's contract\.$/);

    await flowPanel(p).actions.signSecond!();
    await pass(p, 0);
    expect(heading()).toBe("Step 3 of 3: Turn on the guard");
    expect(id("flow-text")).toBe("This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract.");
    expect(() => has("Turn on the guard")).not.toThrow();
  });
});

describe("the trigger told as a fall in the stock", () => {
  const formOnly = (p: Panel) => (find(p.tree(), (x) => "stockIsOnlyCollateral" in x && "payLines" in x).props as { stockIsOnlyCollateral: boolean }).stockIsOnlyCollateral;
  it("the setup form tells the trigger as a fall in the stock when the server says it is the loan's only collateral and there is debt", async () => {
    const only = body({ ...OFF, stockIsOnlyCollateral: true });
    answer = only;
    expect(formOnly(await open(only))).toBe(true);
  });
  it("not when the server does not say so, and not on a loan with no debt", async () => {
    answer = body(OFF);
    expect(formOnly(await open(body(OFF)))).toBe(false);
    const noDebt = body({ ...OFF, stockIsOnlyCollateral: true, debtUnits: "0" });
    answer = noDebt;
    expect(formOnly(await open(noDebt))).toBe(false);
  });
});
