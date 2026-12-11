import { describe, expect, it } from "vitest";
import { afterKey, confirmBeforeSend, gateAfter, parseAfterBody, type AfterRead } from "./afterGate";

const key = (units: bigint) => afterKey("withdraw", 5, units);
const ok = (units: bigint, allowed = true): AfterRead => ({ key: key(units), result: { now: "1.50", after: "1.45", allowed } });

describe("gateAfter: a withdraw runs only on a read for the exact amount in the box", () => {
  it("is disabled with a reason while no read has returned", () => {
    expect(gateAfter(null, key(7n))).toEqual({ ok: false, reason: "Working out your new health factor." });
  });
  it("is disabled while the read on screen is for an older amount, even if it said allowed", () => {
    expect(gateAfter(ok(3n), key(900n))).toEqual({ ok: false, reason: "Working out your new health factor." });
  });
  it("is disabled when the read is for the same amount of another stock", () => {
    const other: AfterRead = { key: afterKey("withdraw", 6, 7n), result: { now: "1.5", after: "1.5", allowed: true } };
    expect(gateAfter(other, key(7n)).ok).toBe(false);
  });
  it("is disabled when the read failed, with a reason", () => {
    expect(gateAfter({ key: key(7n), result: "error" }, key(7n))).toEqual({ ok: false, reason: "We couldn't work out your new health factor. Try again." });
  });
  it("is disabled under the 1.4 limit", () => {
    expect(gateAfter(ok(7n, false), key(7n))).toEqual({ ok: false, reason: "This would take your health factor below 1.40. Withdraw less." });
  });
  it("is enabled only for a matching read that says allowed", () => {
    expect(gateAfter(ok(7n), key(7n))).toEqual({ ok: true, reason: null });
  });
  it("is disabled with nothing typed", () => {
    expect(gateAfter(ok(7n), null)).toEqual({ ok: false, reason: null });
  });
});

describe("confirmBeforeSend: the read is made again for the amount being sent", () => {
  it("refuses when the fresh read is under the limit, whatever the screen said", async () => {
    const r = await confirmBeforeSend(async () => ({ now: "1.5", after: "1.39", allowed: false }));
    expect(r.ok).toBe(false);
  });
  it("refuses when the fresh read fails", async () => {
    expect(await confirmBeforeSend(async () => "error")).toEqual({ ok: false, reason: "We couldn't work out your new health factor. Nothing was sent." });
    expect(await confirmBeforeSend(async () => ({ now: "1.5", after: "1.39", allowed: false }))).toEqual({ ok: false, reason: "This would take your health factor below 1.40. Nothing was sent." });
  });
  it("allows when the fresh read says allowed", async () => {
    expect(await confirmBeforeSend(async () => ({ now: "1.5", after: "1.41", allowed: true }))).toEqual({ ok: true, reason: null });
  });
});

describe("the limit reason can be replaced for another screen", () => {
  it("gateAfter and confirmBeforeSend keep the withdraw words by default and take another reason when given", async () => {
    const under: AfterRead = { key: key(7n), result: { now: "1.5", after: "1.3", allowed: false } };
    expect(gateAfter(under, key(7n), "Other words.")).toEqual({ ok: false, reason: "Other words." });
    expect(await confirmBeforeSend(async () => ({ now: "1.5", after: "1.3", allowed: false }), "Other words.")).toEqual({
      ok: false,
      reason: "Other words. Nothing was sent.",
    });
  });
});

describe("parseAfterBody and the safe borrow amount", () => {
  it("reads maxBorrow as exact units", () => {
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true, maxBorrow: "2399999" })).toEqual({ now: "", after: "1.50", allowed: true, maxBorrow: 2399999n });
  });
  it("leaves the key out when the server gives none or a bad value, so an answer without it stays as before", () => {
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true })).toEqual({ now: "", after: "1.50", allowed: true });
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true, maxBorrow: "-1" })).toEqual({ now: "", after: "1.50", allowed: true });
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true, maxBorrow: 5 })).toEqual({ now: "", after: "1.50", allowed: true });
  });
});

describe("parseAfterBody and stockIsOnlyCollateral", () => {
  it("carries the flag when the server says the stock is the only collateral, and leaves it out otherwise", () => {
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true, stockIsOnlyCollateral: true })).toEqual({ now: "", after: "1.50", allowed: true, stockIsOnlyCollateral: true });
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true, stockIsOnlyCollateral: false })).toEqual({ now: "", after: "1.50", allowed: true });
    expect(parseAfterBody({ now: "", after: "1.50", allowed: true })).toEqual({ now: "", after: "1.50", allowed: true });
  });
});
