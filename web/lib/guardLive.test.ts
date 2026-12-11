import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { changeIsOver, guardTrust, startGuardLive, updatingSeconds, type GuardLive, type GuardRead } from "./guardLive";
import type { GuardView } from "./guardView";

const T0 = 1_800_000_000_000;
const SECOND = 1000;
const MINUTE = 60 * SECOND;
const view = (name: string, active = true) => ({ label: name, rule: { active } }) as unknown as GuardView;

/** A live guard with a scripted reader: each read takes `takes` ms and gives the next answer ("fail" for a failed read). */
function setup(o: { readAt?: number; takes?: number; visible?: boolean; answer?: () => GuardView | "fail" } = {}) {
  let last: GuardRead = { kind: "checking", view: view("first"), startedAt: o.readAt ?? T0 };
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
    expect(t.last().view.label).toBe("read 2");
    await pass(58 * MINUTE);
    expect(t.reads()).toBeGreaterThan(55);
    expect(t.reads()).toBeLessThanOrEqual(60);
  });
  it("reads nothing while the tab is hidden, and at once when it returns", async () => {
    const t = setup();
    await pass(SECOND);
    t.live.setVisible(false);
    await pass(60 * MINUTE);
    expect(t.reads()).toBe(1);
    t.live.setVisible(true);
    // Before the read answers, the hour-old state is not shown as current.
    expect(t.last().kind).toBe("old");
    expect(t.reads()).toBe(2);
    await pass(SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "read 2" } });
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
  it("a failed read keeps the last good state and marks it failing, quietly; the next good read clears the mark", async () => {
    const t = setup({ answer: () => "fail" });
    await pass(SECOND);
    expect(t.last()).toMatchObject({ kind: "checking", failing: true, startedAt: T0, view: { label: "first" } });
    t.answer.next = () => view("back");
    await pass(31 * SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "back" } });
    expect(t.last().failing).toBeFalsy();
  });
  it("after a good read, a failed one keeps it as now but failing; two minutes with no good read make it old", async () => {
    const t = setup();
    await pass(SECOND);
    expect(t.last().kind).toBe("now");
    t.answer.next = () => "fail";
    await pass(70 * SECOND);
    expect(t.last()).toMatchObject({ kind: "now", failing: true, view: { label: "read 1" } });
    await pass(2 * MINUTE);
    expect(guardTrust(t.last(), null)).toBe("old");
  });
  it("while every read fails it reads at most 120 times in an hour", async () => {
    const t = setup({ answer: () => "fail" });
    await pass(60 * MINUTE);
    expect(t.reads()).toBeLessThanOrEqual(120);
  });
  it("a read that never answers makes the state old", async () => {
    const t = setup({ takes: 10 * MINUTE });
    await pass(3 * MINUTE);
    expect(guardTrust(t.last(), null)).toBe("old");
  });
  it("a computer that slept shows the state as old before it reads", async () => {
    const t = setup({ takes: 5 * SECOND });
    await pass(6 * SECOND);
    expect(t.last().kind).toBe("now");
    // Eight hours pass while no timer runs and no event tells the page.
    vi.setSystemTime(T0 + 8 * 60 * MINUTE);
    await pass(5 * SECOND);
    expect(t.last().kind).toBe("old");
    await pass(60 * SECOND);
    expect(t.last().kind).toBe("now");
  });
  it("a clock that was set back: the guard is read again at once", async () => {
    const t = setup();
    await pass(SECOND);
    vi.setSystemTime(T0 - 8 * 60 * MINUTE);
    await pass(6 * SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "read 2" } });
    vi.setSystemTime(T0 - 16 * 60 * MINUTE);
    t.live.setVisible(true);
    expect(t.reads()).toBe(3);
  });
  it("an answer that was on its way while the computer slept does not count as now: the guard is read again", async () => {
    const t = setup({ takes: 2 * SECOND });
    await pass(SECOND);
    vi.setSystemTime(T0 + 8 * 60 * MINUTE);
    await pass(SECOND);
    expect(t.last()).toMatchObject({ kind: "old", view: { label: "read 1" } });
    expect(t.reads()).toBe(2);
    await pass(3 * SECOND);
    expect(t.last()).toMatchObject({ kind: "now", view: { label: "read 2" } });
  });
  it("every page that opens reads the guard at once, and the state it came with never counts as now", async () => {
    for (const readAt of [T0 - 10 * MINUTE, T0, T0 + 10 * MINUTE]) {
      vi.setSystemTime(T0);
      const t = setup({ readAt });
      expect(t.last().kind).toBe("checking");
      expect(t.reads()).toBe(1);
      await pass(SECOND);
      expect(t.last().kind).toBe("now");
      t.live.stop();
    }
  });
  it("a page that opens in a hidden tab reads when it is first shown", async () => {
    const t = setup({ visible: false });
    await pass(MINUTE);
    expect(t.reads()).toBe(0);
    expect(t.last().kind).toBe("checking");
    t.live.setVisible(true);
    expect(t.reads()).toBe(1);
  });
  it("a read that is asked for says whether it worked, and never counts one that was already on its way", async () => {
    const t = setup({ takes: 2 * SECOND });
    await pass(SECOND); // the first read is on its way
    const got: unknown[] = [];
    void t.live.readNow().then((v) => got.push(v?.label ?? null));
    await pass(1500);
    expect(got).toEqual([]);
    t.answer.next = () => "fail";
    await pass(2 * SECOND);
    expect(got).toEqual(["read 2"]);
    void t.live.readNow().then((v) => got.push(v?.label ?? null));
    await pass(2 * SECOND);
    expect(got).toEqual(["read 2", null]);
    void t.live.readNow().then((v) => got.push(v?.label ?? null));
    t.live.stop();
    await pass(0);
    expect(got).toEqual(["read 2", null, null]);
  });
  it("after a transaction it reads at once and often for two minutes, then once a minute again", async () => {
    const t = setup();
    await pass(SECOND);
    t.live.readSoon();
    expect(t.reads()).toBe(2);
    await pass(2 * MINUTE);
    expect(t.reads()).toBeGreaterThan(15);
    expect(t.reads()).toBeLessThanOrEqual(26);
    const before = t.reads();
    await pass(10 * MINUTE);
    expect(t.reads() - before).toBeLessThanOrEqual(11);
  });
  it("a read that was already on its way when the transaction ended is followed by a new one at once", async () => {
    const t = setup({ takes: 2 * SECOND });
    await pass(100);
    t.live.readSoon();
    expect(t.reads()).toBe(1);
    await pass(2 * SECOND);
    expect(t.reads()).toBe(2);
  });
  it("stops for good when the page goes away", async () => {
    const t = setup();
    t.live.stop();
    t.live.readSoon();
    await pass(60 * MINUTE);
    expect(t.reads()).toBe(1);
    expect(t.last().view.label).toBe("first");
  });
});

describe("what the page may claim after a transaction", () => {
  const read = (startedAt: number, active: boolean, kind: GuardRead["kind"] = "now"): GuardRead => ({ kind, view: view("x", active), startedAt });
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
    vi.setSystemTime(T0 + MINUTE);
    expect(guardTrust(read(T0 + MINUTE, true), off)).toBe("now");
    expect(guardTrust(read(T0 + MINUTE, true, "old"), off)).toBe("old");
  });
  it("a read is too old by the clock now, whatever it was called when it came", () => {
    vi.setSystemTime(T0 + 2 * MINUTE + 1);
    expect(guardTrust(read(T0, true), null)).toBe("old");
    vi.setSystemTime(T0 - MINUTE); // the clock was set back
    expect(guardTrust(read(T0, true), null)).toBe("old");
  });
  it("a transaction that is in the future by the clock now (it was set back) does not bring the old state back", () => {
    const later = { wantsActive: false, at: T0 + 60 * MINUTE };
    expect(guardTrust(read(T0, true), later)).toBe("beforeChange");
    expect(guardTrust(read(T0, false), later)).toBe("now");
    expect(changeIsOver(read(T0, true), later)).toBe(false);
  });
  it("a failed read after a good one is quiet for two minutes: the state shows as before, and nothing may be signed on it", () => {
    expect(guardTrust({ ...read(T0, true), failing: true }, null)).toBe("quiet");
    vi.setSystemTime(T0 + 119 * SECOND);
    expect(guardTrust({ ...read(T0, true), failing: true }, null)).toBe("quiet");
    vi.setSystemTime(T0 + 2 * MINUTE + 1);
    expect(guardTrust({ ...read(T0, true), failing: true }, null)).toBe("old");
  });
  it("a page that came with a read and cannot check it stays 'checking' for two minutes, then old", () => {
    expect(guardTrust({ ...read(T0, true, "checking"), failing: true }, null)).toBe("checking");
    vi.setSystemTime(T0 + 2 * MINUTE + 1);
    expect(guardTrust({ ...read(T0, true, "checking"), failing: true }, null)).toBe("old");
  });
  it("the updating line: nothing before 30 seconds of failing, then the whole seconds since the last good read, until it is old", () => {
    const failing = { ...read(T0, true), failing: true };
    expect(updatingSeconds(failing)).toBeNull();
    vi.setSystemTime(T0 + 29 * SECOND);
    expect(updatingSeconds(failing)).toBeNull();
    vi.setSystemTime(T0 + 45 * SECOND + 400);
    expect(updatingSeconds(failing)).toBe(45);
    expect(updatingSeconds(read(T0, true))).toBeNull(); // not failing: an ordinary wait for the next read says nothing
    vi.setSystemTime(T0 + 2 * MINUTE + 1);
    expect(updatingSeconds(failing)).toBeNull(); // old: the warning takes over
  });
  it("the first failed read is quiet even when the last good read was a minute ago; the line comes 30 s after the first FAILED read, the warning after 2 minutes", () => {
    vi.setSystemTime(T0 + MINUTE); // polls are a minute apart: the first failure comes 60 s after the last good read
    const failedAt = T0 + MINUTE;
    const failing = { ...read(T0, true), failing: true, failingSince: failedAt };
    expect(guardTrust(failing, null)).toBe("quiet");
    expect(updatingSeconds(failing)).toBeNull();
    vi.setSystemTime(failedAt + 29 * SECOND);
    expect(updatingSeconds(failing)).toBeNull();
    vi.setSystemTime(failedAt + 30 * SECOND);
    expect(updatingSeconds(failing)).toBe(90); // "Last checked" counts from the last GOOD read
    vi.setSystemTime(failedAt + 119 * SECOND);
    expect(guardTrust(failing, null)).toBe("quiet");
    vi.setSystemTime(failedAt + 2 * MINUTE + 1);
    expect(guardTrust(failing, null)).toBe("old");
    expect(updatingSeconds(failing)).toBeNull();
  });
  it("the live reader marks the time of the first failed read and keeps it while reads keep failing", async () => {
    const t = setup();
    await pass(SECOND);
    t.answer.next = () => "fail";
    await pass(61 * SECOND);
    const first = t.last().failingSince;
    expect(first).toBeGreaterThan(T0);
    await pass(70 * SECOND);
    expect(t.last().failingSince).toBe(first);
    t.answer.next = () => view("back");
    await pass(40 * SECOND);
    expect(t.last().failingSince).toBeUndefined();
  });
  it("what the page came with is only being checked", () => {
    expect(guardTrust(read(T0, true, "checking"), null)).toBe("checking");
    expect(guardTrust(read(T0 - 1, true, "checking"), off)).toBe("beforeChange");
  });
  it("with no transaction the read decides", () => {
    expect(guardTrust(read(T0, true), null)).toBe("now");
    expect(guardTrust(read(T0, true, "old"), null)).toBe("old");
  });
});
