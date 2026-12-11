import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { drillView } from "@/lib/drillView";
import { find, mount, reactWithRuntime } from "../hookHarness";

const hooks = vi.hoisted(() => ({ fake: false }));
vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const fake = reactWithRuntime(actual) as Record<string, unknown>;
  const pick = (name: string) => (...a: unknown[]) => ((hooks.fake ? fake : actual)[name] as (...a: unknown[]) => unknown)(...a);
  return { ...actual, useState: pick("useState"), useEffect: pick("useEffect"), useRef: pick("useRef"), useCallback: pick("useCallback") };
});
const { DrillReplay } = await import("./DrillReplay");

// Each step holds 3 s; the step "Price settled" (recorded name "settled") holds 4.5 s.
const HOLD = 3000;
const SETTLED_HOLD = 4500;
const clickBtn = (m: ReturnType<typeof mount>, label: string) => (find(m.tree(), (p, t) => t === "button" && p.children === label).props.onClick as () => void)();
const stepNow = (m: ReturnType<typeof mount>) => String(find(m.tree(), (p, t) => t === "strong" && typeof p.children === "string" && p.children.startsWith("Step ")).props.children);
const hasBtn = (m: ReturnType<typeof mount>, label: string) => {
  try {
    find(m.tree(), (p, t) => t === "button" && p.children === label);
    return true;
  } catch {
    return false;
  }
};
const reducedMotion = (reduced: boolean) => {
  (globalThis as { window?: unknown }).window = { matchMedia: () => ({ matches: reduced }) };
};

beforeEach(() => {
  hooks.fake = true;
  vi.useFakeTimers();
  reducedMotion(false);
});
afterEach(() => {
  vi.useRealTimers();
  delete (globalThis as { window?: unknown }).window;
});

async function tick(m: ReturnType<typeof mount>, ms: number) {
  vi.advanceTimersByTime(ms);
  await m.settle();
}

describe("the replay plays on its own", () => {
  it("starts when the button opens it, and moves one step about every 3 seconds", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    expect(stepNow(m)).toBe("Step 1 of 5");
    await tick(m, HOLD - 100);
    expect(stepNow(m)).toBe("Step 1 of 5");
    await tick(m, 200);
    expect(stepNow(m)).toBe("Step 2 of 5");
    await tick(m, HOLD);
    expect(stepNow(m)).toBe("Step 3 of 5");
    m.unmount();
  });
  it("has not moved at 2.9 seconds and has at 3 seconds", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    await tick(m, 2900);
    expect(stepNow(m)).toBe("Step 1 of 5");
    await tick(m, 100);
    expect(stepNow(m)).toBe("Step 2 of 5");
    m.unmount();
  });
  it("holds the step 'Price settled' until 4.5 seconds, matched by the recorded step name, not by place", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    for (let i = 0; i < 3; i++) await tick(m, HOLD);
    expect(stepNow(m)).toBe("Step 4 of 5");
    await tick(m, 4400);
    expect(stepNow(m)).toBe("Step 4 of 5");
    await tick(m, 100);
    expect(stepNow(m)).toBe("Step 5 of 5");
    m.unmount();
  });
  it("matches 'Price settled' by the recorded name: in a reordered copy it holds at step 3, and the step that sits in its old place does not", async () => {
    const drill = (await import("../../../docs/drill/drill.json")).default;
    const [staged, ruleSet, fell, settled, protectedStep] = drill.steps;
    const reordered = { ...drill, steps: [staged, ruleSet, settled, fell, protectedStep] } as typeof drill;
    const m = mount(DrillReplay, { view: drillView({}, reordered) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    await tick(m, HOLD);
    await tick(m, HOLD);
    expect(stepNow(m)).toBe("Step 3 of 5");
    await tick(m, 4400);
    expect(stepNow(m)).toBe("Step 3 of 5");
    await tick(m, 100);
    expect(stepNow(m)).toBe("Step 4 of 5");
    await tick(m, 2900);
    expect(stepNow(m)).toBe("Step 4 of 5");
    await tick(m, 100);
    expect(stepNow(m)).toBe("Step 5 of 5");
    m.unmount();
  });
  it("keeps the holds in one named map by recorded step, with a default", async () => {
    const { STEP_HOLD_MS, DEFAULT_HOLD_MS } = await import("./DrillReplay");
    expect(DEFAULT_HOLD_MS).toBe(3000);
    expect(STEP_HOLD_MS).toEqual({ settled: 4500 });
  });
  it("stops at the last step and does not go past it", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    for (let i = 0; i < 6; i++) await tick(m, SETTLED_HOLD);
    expect(stepNow(m)).toBe("Step 5 of 5");
    m.unmount();
  });
  it("does not play by itself when it is open already (a link to the receipt, or a closed page that rendered open)", async () => {
    const m = mount(DrillReplay, { view: drillView({}), initiallyOpen: true });
    await tick(m, 15000);
    expect(stepNow(m)).toBe("Step 1 of 5");
    m.unmount();
  });
  it("Next step moves one step and stops the self-play, so the reader keeps control", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    clickBtn(m, "Next step");
    await m.settle();
    expect(stepNow(m)).toBe("Step 2 of 5");
    await tick(m, 15000);
    expect(stepNow(m)).toBe("Step 2 of 5");
    m.unmount();
  });
  it("Pause stops it and Play starts it again, from where it is", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    await tick(m, HOLD);
    clickBtn(m, "Pause");
    await m.settle();
    await tick(m, 15000);
    expect(stepNow(m)).toBe("Step 2 of 5");
    expect(hasBtn(m, "Play")).toBe(true);
    clickBtn(m, "Play");
    await m.settle();
    await tick(m, HOLD);
    expect(stepNow(m)).toBe("Step 3 of 5");
    m.unmount();
  });
  it("Start again goes back to step 1 and plays", async () => {
    const m = mount(DrillReplay, { view: drillView({}), startAtReceipt: true });
    expect(stepNow(m)).toBe("Step 5 of 5");
    clickBtn(m, "Start again");
    await m.settle();
    expect(stepNow(m)).toBe("Step 1 of 5");
    await tick(m, HOLD);
    expect(stepNow(m)).toBe("Step 2 of 5");
    m.unmount();
  });
  it("stops the timer when the reader leaves the page", async () => {
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    m.unmount();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("prefers-reduced-motion", () => {
  it("shows the final state at once when the replay is opened, and nothing plays", async () => {
    reducedMotion(true);
    const m = mount(DrillReplay, { view: drillView({}) });
    clickBtn(m, "Replay the test run");
    await m.settle();
    expect(stepNow(m)).toBe("Step 5 of 5");
    await tick(m, 15000);
    expect(stepNow(m)).toBe("Step 5 of 5");
    expect(vi.getTimerCount()).toBe(0);
    m.unmount();
  });
  it("lets the reader still start again and step by hand", async () => {
    reducedMotion(true);
    const m = mount(DrillReplay, { view: drillView({}), startAtReceipt: true });
    clickBtn(m, "Start again");
    await m.settle();
    expect(stepNow(m)).toBe("Step 1 of 5");
    await tick(m, 15000);
    expect(stepNow(m)).toBe("Step 1 of 5");
    clickBtn(m, "Next step");
    await m.settle();
    expect(stepNow(m)).toBe("Step 2 of 5");
    m.unmount();
  });
});
