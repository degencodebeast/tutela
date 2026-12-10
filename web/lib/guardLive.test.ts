import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardTrust, startGuardLive, type GuardLive, type GuardRead } from "./guardLive";
import type { GuardView } from "./guardView";

const T0 = 1_800_000_000_000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const view = (name: string, active = true) => ({ label: name, rule: { active } }) as unknown as GuardView;

/** A live guard with a scripted reader: each read takes `takes` ms and gives the next answer ("fail" for a failed read). */
function setup(o: { readAt?: number; takes?: number; visible?: boolean; answer?: () => GuardView | "fail" } = {}) {
  let last: GuardRead = { kind: "now", view: view("first"), startedAt: o.readAt ?? T0 };
  let reads = 0;
  const answer = { next: o.answer ?? (() => view(`read ${reads}`)) };
  const live: GuardLive = startGuardLive({
    read: last,
    visible: o.visible ?? true,
    load: () => {
      reads += 1;
      const a = answer.next();
      return new Promise((resolve, reject) => setTimeout(() => (a === "fail" ? reject(new Error("no")) : resolve(a)), o.takes ?? 100));
    },
    onRead: (r) => (last = r),
  });
  return { live, answer, reads: () => reads, last: () => last };
}
const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
});
afterEach(() => vi.useRealTimers());

describe("an open loan tab reads the guard again by itself", () => {
  it("reads about once a minute while it is visible: at most 60 reads in an hour", async () => {
    const t = setup();
    await pass(61 * SECOND);
    expect(t.last().view.label).toBe("read 1");
    await pass(59 * MINUTE);
    expect(t.reads()).toBeGreaterThan(55);
    expect(t.reads()).toBeLessThanOrEqual(60);
  });
  it("reads nothing while the tab is hidden, and at once when it returns", async () => {
    const t = setup();
    t.live.setVisible(false);
    await pass(60 * MINUTE);
    expect(t.reads()).toBe(0);
    t.live.setVisible(true);
    // Before the read answers, the hour-old state is not shown as current.
    expect(t.last().kind).toBe("old");
    expect(t.reads()).toBe(1);
    await pass(SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "read 1" } });
  });
  it("a tab that is switched back and forth fast does not read at every switch", async () => {
    const t = setup();
    for (let i = 0; i < 50; i++) {
      t.live.setVisible(false);
      t.live.setVisible(true);
      await pass(100);
    }
    expect(t.reads()).toBeLessThanOrEqual(2);
  });
  it("a failed read makes the state old at once, and it is tried again", async () => {
    const t = setup({ answer: () => "fail" });
    await pass(61 * SECOND);
    expect(t.last()).toMatchObject({ kind: "old", startedAt: T0, view: { label: "first" } });
    t.answer.next = () => view("back");
    await pass(31 * SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "back" } });
  });
  it("while every read fails it reads at most 120 times in an hour", async () => {
    const t = setup({ answer: () => "fail" });
    await pass(60 * MINUTE);
    expect(t.reads()).toBeLessThanOrEqual(120);
  });
  it("a read that never answers makes the state old", async () => {
    const t = setup({ takes: 10 * MINUTE });
    await pass(3 * MINUTE);
    expect(t.last().kind).toBe("old");
  });
  it("a computer that slept shows the state as old before it reads", async () => {
    const t = setup({ takes: 5 * SECOND });
    vi.setSystemTime(T0 + 8 * 60 * MINUTE);
    await pass(60 * SECOND);
    expect(t.last().kind).toBe("old");
    await pass(6 * SECOND);
    expect(t.last().kind).toBe("now");
  });
  it("a page that was read long ago, or by a clock that differs, starts old and reads at once", async () => {
    for (const readAt of [T0 - 10 * MINUTE, T0 + 10 * MINUTE]) {
      vi.setSystemTime(T0);
      const t = setup({ readAt });
      expect(t.last().kind).toBe("old");
      expect(t.reads()).toBe(1);
      t.live.stop();
    }
  });
  it("after a transaction it reads at once and often for two minutes, then once a minute again", async () => {
    const t = setup();
    t.live.readSoon();
    expect(t.reads()).toBe(1);
    await pass(2 * MINUTE);
    expect(t.reads()).toBeGreaterThan(15);
    expect(t.reads()).toBeLessThanOrEqual(25);
    const before = t.reads();
    await pass(10 * MINUTE);
    expect(t.reads() - before).toBeLessThanOrEqual(11);
  });
  it("a read that was already on its way when the transaction ended is followed by a new one at once", async () => {
    const t = setup({ takes: 2 * SECOND });
    await pass(60 * SECOND + 100);
    expect(t.reads()).toBe(1);
    t.live.readSoon();
    await pass(2 * SECOND);
    expect(t.reads()).toBe(2);
  });
  it("stops for good when the page goes away", async () => {
    const t = setup();
    t.live.readSoon();
    t.live.stop();
    await pass(60 * MINUTE);
    expect(t.reads()).toBe(1);
    expect(t.last().view.label).toBe("first");
  });
});

describe("what the page may claim after a transaction", () => {
  const read = (startedAt: number, active: boolean, kind: "now" | "old" = "now"): GuardRead => ({ kind, view: view("x", active), startedAt });
  const off = { wantsActive: false, at: T0 };
  it("a read from before a turn-off never counts for the guard's state", () => {
    expect(guardTrust(read(T0 - 1, true), off)).toBe("beforeChange");
  });
  it("a read right after the turn-off that still shows the rule may come from a node that is behind", () => {
    expect(guardTrust(read(T0 + 5 * SECOND, true), off)).toBe("beforeChange");
  });
  it("a read that shows the rule off is believed at once", () => {
    expect(guardTrust(read(T0 + 1, false), off)).toBe("now");
  });
  it("a read a minute later is believed whatever it shows", () => {
    expect(guardTrust(read(T0 + MINUTE, true), off)).toBe("now");
    expect(guardTrust(read(T0 + MINUTE, true, "old"), off)).toBe("old");
  });
  it("with no transaction the read decides", () => {
    expect(guardTrust(read(T0, true), null)).toBe("now");
    expect(guardTrust(read(T0, true, "old"), null)).toBe("old");
  });
});
