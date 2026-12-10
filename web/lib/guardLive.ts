import type { GuardView } from "./guardView";

/** An open, visible tab reads the guard again this often: at most 60 reads an hour. */
const READ_EVERY_MS = 60_000;
/** After a failed read: at most 120 reads an hour. */
const READ_AGAIN_MS = 30_000;
/** After a transaction: every 5 s, 24 times (two minutes), then at the normal rate. */
const READ_SOON_MS = 5_000;
const READ_SOON_TIMES = 24;
/** A tab that returns reads at once, but never sooner than this after the last read started. */
const MIN_GAP_MS = 5_000;
/** A read older than this is not shown as the guard's state now. It covers one normal wait plus one slow read. */
const OLD_AFTER_MS = 120_000;
/** Longer than the page server's own longest limit (30 s on a local copy of Base). */
const READ_TIMEOUT_MS = 40_000;
/** How far the page server's clock may be ahead of this computer's. */
const CLOCK_AHEAD_MS = 5_000;
/** A read that started this long after a transaction cannot come from a node that is still behind it. */
const SETTLED_MS = 60_000;

/** The last good read of the guard. "old": a later read failed or did not answer, or too much time passed, so it may not be true now. */
export type GuardRead = { kind: "now" | "old"; view: GuardView; startedAt: number };

/** A sent transaction that turns the guard on or off: what a read must show to prove it, and when the page learned of it. */
export type GuardChange = { wantsActive: boolean; at: number };

/** Whether the last read may be shown as the guard's state: now, too old, or from before a transaction. */
export type GuardTrust = "now" | "old" | "beforeChange";

export function guardTrust(read: GuardRead, change: GuardChange | null): GuardTrust {
  if (change !== null && read.view.rule.active !== change.wantsActive && read.startedAt < change.at + SETTLED_MS) return "beforeChange";
  return read.kind;
}

export type GuardLive = {
  setVisible: (visible: boolean) => void;
  /** Reads at once, then often for two minutes: a transaction was sent. */
  readSoon: () => void;
  stop: () => void;
};

/** Keeps the read of the guard fresh while the tab is visible. One read runs at a time; `onRead` hears of every change. */
export function startGuardLive(o: { read: GuardRead; visible: boolean; load: () => Promise<GuardView>; onRead: (read: GuardRead) => void }): GuardLive {
  let read = o.read;
  let visible = o.visible;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStart = read.startedAt;
  let running = false;
  let again = false;
  let soonLeft = 0;
  let lastFailed = false;

  const show = (next: GuardRead) => {
    read = next;
    o.onRead(next);
  };
  const markOld = () => {
    if (read.kind === "now") show({ ...read, kind: "old" });
  };
  const markOldByAge = () => {
    const age = Date.now() - read.startedAt;
    if (age > OLD_AFTER_MS || age < -CLOCK_AHEAD_MS) markOld();
  };
  const schedule = () => {
    clearTimeout(timer);
    if (stopped || !visible) return;
    timer = setTimeout(run, soonLeft > 0 ? READ_SOON_MS : lastFailed ? READ_AGAIN_MS : READ_EVERY_MS);
  };

  async function run() {
    clearTimeout(timer);
    if (stopped) return;
    markOldByAge();
    if (running) {
      again = true;
      return;
    }
    running = true;
    const startedAt = Date.now();
    lastStart = startedAt;
    if (soonLeft > 0) soonLeft -= 1;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => (timeout = setTimeout(() => reject(new Error("the read took too long")), READ_TIMEOUT_MS)));
    try {
      const view = await Promise.race([o.load(), tooLong]);
      lastFailed = false;
      if (!stopped) show({ kind: "now", view, startedAt });
    } catch {
      lastFailed = true;
      if (!stopped) markOld();
    }
    clearTimeout(timeout);
    running = false;
    if (again && visible) {
      again = false;
      void run();
    } else {
      schedule();
    }
  }

  markOldByAge();
  if (read.kind === "old" && visible) void run();
  else schedule();

  return {
    setVisible(next) {
      visible = next;
      if (!visible) return clearTimeout(timer);
      markOldByAge();
      if (Date.now() - lastStart >= MIN_GAP_MS) void run();
      else schedule();
    },
    readSoon() {
      soonLeft = READ_SOON_TIMES;
      void run();
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
