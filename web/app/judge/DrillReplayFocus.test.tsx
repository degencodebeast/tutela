import { describe, expect, it, vi } from "vitest";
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

type Ref = { current: { focus: () => void } | null };
const click = (m: ReturnType<typeof mount>, label: string) => (find(m.tree(), (p) => p.children === label).props.onClick as () => void)();

function open() {
  hooks.fake = true;
  const m = mount(DrillReplay, { view: drillView({}), initiallyOpen: true });
  const focus = vi.fn();
  (find(m.tree(), (p) => p.id === "drill-steps").props.ref as Ref).current = { focus };
  return { m, focus };
}

describe("the replay keeps the keyboard focus", () => {
  it("leaves the focus on the Next step key while it stays usable", async () => {
    const { m, focus } = open();
    for (let i = 0; i < 3; i++) {
      click(m, "Next step");
      await m.settle();
    }
    expect(focus).not.toHaveBeenCalled();
    m.unmount();
  });
  it("moves the focus to the steps when Next step turns off at the receipt, so it is not lost", async () => {
    const { m, focus } = open();
    for (let i = 0; i < 4; i++) {
      click(m, "Next step");
      await m.settle();
    }
    expect(focus).toHaveBeenCalledTimes(1);
    m.unmount();
  });
  it("moves the focus to the steps when Start again turns off, and not before", async () => {
    const { m, focus } = open();
    click(m, "Next step");
    await m.settle();
    click(m, "Start again");
    await m.settle();
    expect(focus).toHaveBeenCalledTimes(1);
    m.unmount();
  });
});
