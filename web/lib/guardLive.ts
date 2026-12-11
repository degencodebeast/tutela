import { checkMoved, watchedForRescue, type GuardCheck, type GuardView } from "./guardView";

/** An open, visible tab reads the guard again this often: at most 60 reads an hour. */
const READ_EVERY_MS = 60_000;
/** After a failed read: at most 120 reads an hour. */
const READ_AGAIN_MS = 30_000;
/** After a transaction: every 5 s, 24 times (two minutes), then at the normal rate. */
const READ_SOON_MS = 5_000;
/**
 * A guarded loan with debt in a visible tab: between two full reads, a small check every 5 s (one node request: the position at one block). A
 * check that shows the position or the health factor moved starts a full read at once, so a rescue shows within about 5 s.
 */
const CHECK_EVERY_MS = 5_000;
const READ_SOON_TIMES = 24;
/** A tab that returns reads at once, but never sooner than this after the last read started. */
const MIN_GAP_MS = 5_000;
/** A read older than this is not shown as the guard's state now. It covers one normal wait plus one slow read. */
const OLD_AFTER_MS = 120_000;
/** Longer than the page server's own longest limit (30 s on a local copy of Base). */
const READ_TIMEOUT_MS = 40_000;
/** The age of the last read is looked at again this often: timers stop while a computer sleeps, and no event says that it woke up. */
const LOOK_AT_CLOCK_MS = 5_000;
/** How far a read's start may be ahead of this computer's clock. */
const CLOCK_AHEAD_MS = 5_000;
/** A read that started this long after a transaction cannot come from a node that is still behind it. */
const SETTLED_MS = 60_000;

/**
 * The last good read of the guard. "checking": it came with the page (the browser may have kept it), and this page has not read the guard
 * itself yet. "old": a later read failed or did not answer, or too much time passed. Only "now" may be shown as the guard's state.
 */
export type GuardRead = { kind: "checking" | "now" | "old"; view: GuardView; startedAt: number; failing?: boolean; failingSince?: number };

/** A failing read says nothing to the reader for this long, then a quiet line says that the page is updating. */
export const QUIET_MS = 30_000;

/** A sent transaction that turns the guard on or off: what a read must show to prove it, and when the page learned of it. */
export type GuardChange = { wantsActive: boolean; at: number };

/** A change that is in the future, as the clock was set back: the wait for a read after it starts again now. Else null. */
export function changeFromNow(change: GuardChange): GuardChange | null {
  return ageOf(change.at) === Infinity ? { ...change, at: Date.now() } : null;
}

/** Whether the last read may be shown as the guard's state: now, not checked yet, too old, or from before a transaction. */
export type GuardTrust = GuardRead["kind"] | "beforeChange" | "quiet";

/** How long ago a kept time was. One in the future comes from before the clock was set back: it counts as long ago. */
export function ageOf(at: number): number {
  const age = Date.now() - at;
  return age < -CLOCK_AHEAD_MS ? Infinity : age;
}

/** The age of a read by the clock on the wall, from its start: a read that was on its way while the computer slept is old when it arrives. */
function tooOld(startedAt: number): boolean {
  return ageOf(startedAt) > OLD_AFTER_MS;
}

/** The read started long enough after the transaction. */
function after(read: GuardRead, change: GuardChange): boolean {
  return read.startedAt >= change.at + SETTLED_MS;
}

/** Asked at every render, so it looks at the clock itself: "now" ends without any event. */
export function guardTrust(read: GuardRead, change: GuardChange | null): GuardTrust {
  if (change !== null && read.view.rule.active !== change.wantsActive && !after(read, change)) return "beforeChange";
  if (read.kind === "now" && !read.failing && tooOld(read.startedAt)) return "old";
  if (read.failing && read.kind !== "old") {
    // The reads fail but the first failed read is less than two minutes old: the page shows the last good state as it was, says nothing, and lets nothing be
    // signed on it. The time counts from the first FAILED read: polls are a minute apart, so the last good read is already old at the first failure.
    if (tooOld(read.failingSince ?? read.startedAt)) return "old";
    return read.kind === "checking" ? "checking" : "quiet";
  }
  return read.kind;
}

/** The whole seconds since the last good read, once the reads have failed for QUIET_MS (counted from the first failed read) and it is not old yet; else null. */
export function updatingSeconds(read: GuardRead): number | null {
  const since = read.failingSince ?? read.startedAt;
  if (!read.failing || read.kind !== "now" || tooOld(since)) return null;
  return ageOf(since) >= QUIET_MS ? Math.floor(ageOf(read.startedAt) / 1000) : null;
}

/** A read that came long enough after the transaction: from here the read alone decides, whatever it shows. */
export function changeIsOver(read: GuardRead, change: GuardChange): boolean {
  return read.kind === "now" && !tooOld(read.startedAt) && after(read, change);
}

export type GuardLive = {
  /** The tab was shown, hidden, or may have woken up: a visible tab reads again unless it just did. */
  setVisible: (visible: boolean) => void;
  /** Reads at once, then often for two minutes: a transaction was sent. */
  readSoon: () => void;
  /** A read that starts after this call, or null when it failed. */
  readNow: () => Promise<GuardView | null>;
  stop: () => void;
};

/** Reads the guard at once and keeps the read fresh while the tab is visible. One read runs at a time; `onRead` hears of every change. */
export function startGuardLive(o: {
  read: GuardRead;
  visible: boolean;
  load: () => Promise<GuardView>;
  onRead: (read: GuardRead) => void;
  /** The small 5 s check (see CHECK_EVERY_MS). Without it, a visible tab makes one full read a minute. */
  check?: () => Promise<GuardCheck>;
}): GuardLive {
  let read = o.read;
  let visible = o.visible;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let lastStart = -Infinity;
  let running = false;
  let again = false;
  let soonLeft = 0;
  let lastFailed = false;
  // The callers of readNow. Those in `asked` wait for the next read to start, those in `served` for the running one to end.
  let asked: Array<(view: GuardView | null) => void> = [];
  let served: Array<(view: GuardView | null) => void> = [];

  const show = (next: GuardRead) => {
    read = next;
    o.onRead(next);
  };
  const markOld = () => {
    if (read.kind !== "old") show({ ...read, kind: "old" });
  };
  const lookAtClock = () => {
    if (read.kind === "now" && tooOld(read.startedAt)) markOld();
  };
  const answer = (view: GuardView | null) => {
    for (const resolve of served.splice(0)) resolve(view);
  };
  const schedule = () => {
    clearTimeout(timer);
    if (stopped || !visible) return;
    if (soonLeft === 0 && !lastFailed && o.check && watchedForRescue(read.view) && ageOf(lastStart) < READ_EVERY_MS - CHECK_EVERY_MS) {
      timer = setTimeout(check, CHECK_EVERY_MS);
      return;
    }
    const wait = soonLeft > 0 ? READ_SOON_MS : lastFailed ? READ_AGAIN_MS : READ_EVERY_MS;
    // The minute read counts from the start of the last full read, so the checks in between never push it back.
    timer = setTimeout(run, soonLeft > 0 || lastFailed || !o.check ? wait : Math.max(0, wait - ageOf(lastStart)));
  };

  /** One small check. Only a moved position or health factor, at a later block, starts a full read; a check that fails changes nothing. */
  async function check() {
    clearTimeout(timer);
    if (stopped || running) return;
    let c: GuardCheck | null = null;
    try {
      c = await o.check!();
    } catch {
      c = null;
    }
    if (stopped || running) return;
    if (c !== null && checkMoved(read.view, c)) void run();
    else schedule();
  };

  async function run() {
    clearTimeout(timer);
    if (stopped) return;
    lookAtClock();
    if (running) {
      again = true;
      return;
    }
    running = true;
    served = asked;
    asked = [];
    const startedAt = Date.now();
    lastStart = startedAt;
    if (soonLeft > 0) soonLeft -= 1;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => (timeout = setTimeout(() => reject(new Error("the read took too long")), READ_TIMEOUT_MS)));
    try {
      const view = await Promise.race([o.load(), tooLong]);
      lastFailed = false;
      const late = tooOld(startedAt);
      if (late) again = true;
      if (!stopped) show({ kind: late ? "old" : "now", view, startedAt });
      answer(late || stopped ? null : view);
    } catch {
      lastFailed = true;
      // The last good read stays as it was and is only marked failing: the page says nothing for a while (guardTrust, updatingSeconds).
      if (!stopped) show({ ...read, failing: true, failingSince: read.failingSince ?? Date.now() });
      answer(null);
    }
    clearTimeout(timeout);
    running = false;
    if (again && (visible || asked.length > 0)) {
      again = false;
      void run();
    } else {
      schedule();
    }
  }

  const clock = setInterval(() => {
    const was = read.kind;
    lookAtClock();
    if (was === "now" && read.kind === "old" && visible) void run();
  }, LOOK_AT_CLOCK_MS);
  if (visible) void run();

  return {
    setVisible(next) {
      visible = next;
      if (!visible) return clearTimeout(timer);
      lookAtClock();
      if (ageOf(lastStart) >= MIN_GAP_MS) void run();
      else schedule();
    },
    readSoon() {
      soonLeft = READ_SOON_TIMES;
      void run();
    },
    readNow() {
      if (stopped) return Promise.resolve(null);
      return new Promise((resolve) => {
        asked.push(resolve);
        void run();
      });
    },
    stop() {
      stopped = true;
      clearTimeout(timer);
      clearInterval(clock);
      served.push(...asked.splice(0));
      answer(null);
    },
  };
}
