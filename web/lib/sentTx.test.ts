import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { checkAgain, parseSentTx, watchSent } from "./sentTx";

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

describe("the way out when a transaction never runs", () => {
  const MINUTE = 60_000;
  const check = (o: { result?: "success" | "failed" | "unknown"; read?: "known" | "read" | "failed"; age?: number }) =>
    checkAgain({ look: async () => o.result ?? "unknown", readAgain: async () => o.read ?? "read", at: Date.now() - (o.age ?? MINUTE) });
  it("a result that is found ends it", async () => {
    expect(await check({ result: "success" })).toEqual({ kind: "known", result: "success" });
    expect(await check({ result: "failed", read: "failed" })).toEqual({ kind: "known", result: "failed" });
  });
  it("no result a minute after the send, and the page was read again: it unlocks", async () => {
    expect(await check({})).toEqual({ kind: "unlock" });
  });
  it("a read that failed, or a send less than a minute ago, stays locked and says why", async () => {
    expect(await check({ read: "failed" })).toEqual({ kind: "locked", why: "This page could not read again, so it stays locked. Check again later." });
    expect(await check({ age: MINUTE - 1 })).toEqual({ kind: "locked", why: "There is no result yet. Check again one minute after you sent it." });
  });
  it("a read that shows the result says nothing more", async () => {
    expect(await check({ read: "known" })).toEqual({ kind: "done" });
  });
});

describe("a transaction that the browser kept", () => {
  it.each([
    [{ hash: `0x${"ab".repeat(32)}`, step: "main" }, true],
    [{ hash: null, reason: "timeout", step: "approval" }, true],
    [{ hash: null, step: "main" }, false],
    [{ hash: "a link", step: "main" }, false],
    [{ hash: `0x${"ab".repeat(32)}`, step: "other" }, false],
    [null, false],
    ["x", false],
  ])("%j", (raw, good) => {
    expect(parseSentTx(raw)).toEqual(good ? raw : null);
  });
});
