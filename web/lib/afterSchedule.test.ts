import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scheduleAfterRead } from "./afterSchedule";

describe("scheduleAfterRead", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("runs the read once after the delay when the page is not sending", () => {
    const run = vi.fn();
    scheduleAfterRead({ busy: false, delayMs: 300, run });
    vi.advanceTimersByTime(299);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("starts no read while the page is sending a write", () => {
    const run = vi.fn();
    scheduleAfterRead({ busy: true, delayMs: 300, run });
    vi.advanceTimersByTime(10_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("cancel stops a read that has not started", () => {
    const run = vi.fn();
    const cancel = scheduleAfterRead({ busy: false, delayMs: 300, run });
    vi.advanceTimersByTime(100);
    cancel();
    vi.advanceTimersByTime(10_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("a read that already started is not stopped by cancel", () => {
    const run = vi.fn();
    const cancel = scheduleAfterRead({ busy: false, delayMs: 300, run });
    vi.advanceTimersByTime(300);
    cancel();
    expect(run).toHaveBeenCalledTimes(1);
  });
});
