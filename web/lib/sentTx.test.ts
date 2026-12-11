import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SentResult } from "./flows";
import { checkAgain, didNotMove, parseSentTx, watchSent } from "./sentTx";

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
  const check = (o: { result?: SentResult; read?: "known" | "read" | "failed" | "unchanged"; age?: number; hash?: boolean; harms?: boolean }) =>
    checkAgain({ look: async () => o.result ?? "unknown", readAgain: async () => o.read ?? "read", at: Date.now() - (o.age ?? MINUTE), hasHash: o.hash ?? true, harms: o.harms ?? false });
  const NOT_CHECKED = { kind: "locked", why: "We couldn't check if it went through, so this page stays locked." };
  it("a result that is found ends it", async () => {
    expect(await check({ result: "success" })).toEqual({ kind: "known", result: "success" });
    expect(await check({ result: "failed", read: "failed" })).toEqual({ kind: "known", result: "failed" });
  });
  it("a node that says not found a minute after the send, and the page was read again: it unlocks", async () => {
    expect(await check({ result: "notFound" })).toEqual({ kind: "unlock" });
  });
  it("a borrow or a withdrawal also needs an unchanged loan: sped up in the wallet, it runs under another hash", async () => {
    expect(await check({ result: "notFound", harms: true })).toEqual(NOT_CHECKED);
    expect(await check({ result: "notFound", harms: true, read: "unchanged" })).toEqual({ kind: "unlock" });
    expect(await check({ result: "unknown", harms: true, read: "unchanged" })).toEqual(NOT_CHECKED);
  });
  it("a lookup that did not work never unlocks, whatever the page read", async () => {
    expect(await check({ result: "unknown" })).toEqual(NOT_CHECKED);
    expect(await check({ result: "unknown", read: "unchanged" })).toEqual(NOT_CHECKED);
    expect(await check({ result: "unknown", hash: false })).toEqual(NOT_CHECKED);
  });
  it("with no hash, a loan that did not change unlocks", async () => {
    expect(await check({ result: "unknown", hash: false, read: "unchanged" })).toEqual({ kind: "unlock" });
    expect((await check({ result: "unknown", hash: false, read: "unchanged", age: MINUTE - 1 })).kind).toBe("locked");
  });
  it("a read that failed, or a send less than a minute ago, stays locked and says why", async () => {
    expect(await check({ result: "notFound", read: "failed" })).toEqual({ kind: "locked", why: "We still can't check it, so this page stays locked. Try again later." });
    expect(await check({ result: "notFound", age: MINUTE - 1 })).toEqual({ kind: "locked", why: "No result yet. Wait a minute after you send it, then check again." });
  });
  it("a clock that was set back since does not lock it", async () => {
    expect(await check({ result: "notFound", age: -8 * 60 * MINUTE })).toEqual({ kind: "unlock" });
  });
  it("a read that shows the result says nothing more", async () => {
    expect(await check({ read: "known" })).toEqual({ kind: "done" });
  });
  it("what did not move: a debt with a little interest; not a fall, a part, or the whole amount", () => {
    expect(didNotMove(1000n, 1000n, 100n)).toBe(true);
    expect(didNotMove(1000n, 1001n, 100n)).toBe(true);
    for (const now of [999n, 1050n, 1100n]) expect(didNotMove(1000n, now, 100n)).toBe(false);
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
