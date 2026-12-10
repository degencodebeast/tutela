import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { watchSent } from "./sentTx";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

describe("a sent transaction is looked up until its result is known", () => {
  it("looks again after 5 s, says the result once, and stops", async () => {
    const results = ["unknown", "unknown", "success"] as const;
    let looks = 0;
    const known = vi.fn();
    watchSent(async () => results[looks++]!, known);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(known.mock.calls).toEqual([["success"]]);
    expect(looks).toBe(3);
  });
  it("looks often for two minutes, then once a minute", async () => {
    let looks = 0;
    watchSent(async () => (looks++, "unknown"), vi.fn());
    await vi.advanceTimersByTimeAsync(120_000);
    expect(looks).toBe(24);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(looks).toBeLessThanOrEqual(84);
  });
  it("stops when the page goes away, also while a look is on its way", async () => {
    const known = vi.fn();
    const stop = watchSent(() => new Promise((r) => setTimeout(() => r("success"), 1000)), known);
    await vi.advanceTimersByTimeAsync(5_500);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(known).not.toHaveBeenCalled();
  });
});
