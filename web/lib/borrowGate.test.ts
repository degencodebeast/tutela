import { describe, expect, it } from "vitest";
import { borrowKey, readBorrowAfter } from "./borrowApi";
import { BORROW_LIMIT_TEXT, gateAfter, confirmBeforeSend, parseAfterBody, type AfterRead } from "./afterGate";

const dep = { reserveId: 5, units: 10_000_000n };
const read = (key: string, allowed: boolean): AfterRead => ({ key, result: { now: "", after: "1.30", allowed } });

describe("borrowKey: the exact question a read answered", () => {
  it("changes with the borrow amount, the deposit stock and the deposit amount", () => {
    const base = borrowKey(25_000_000n, dep);
    expect(borrowKey(25_000_001n, dep)).not.toBe(base);
    expect(borrowKey(25_000_000n, { ...dep, reserveId: 6 })).not.toBe(base);
    expect(borrowKey(25_000_000n, { ...dep, units: 10_000_001n })).not.toBe(base);
    expect(borrowKey(25_000_000n, null)).not.toBe(base);
  });
  it("does not mix the borrow amount with the deposit amount", () => {
    expect(borrowKey(1n, { reserveId: 5, units: 2n })).not.toBe(borrowKey(2n, { reserveId: 5, units: 1n }));
  });
});

describe("a borrow is blocked under 1.4 with the borrow words", () => {
  const LIMIT = "This would take your health factor below 1.40. Borrow less or deposit more.";
  it("is the page's own borrow words", () => {
    expect(BORROW_LIMIT_TEXT).toBe(LIMIT);
  });
  it("gives the borrow reason, not the withdraw one", () => {
    const k = borrowKey(5n, null);
    expect(gateAfter(read(k, false), k, LIMIT)).toEqual({ ok: false, reason: LIMIT });
  });
  it("lets a read at or over the limit pass", () => {
    const k = borrowKey(5n, null);
    expect(gateAfter(read(k, true), k, LIMIT)).toEqual({ ok: true, reason: null });
  });
  it("blocks a read made for an older amount", () => {
    expect(gateAfter(read(borrowKey(4n, null), true), borrowKey(5n, null), LIMIT).ok).toBe(false);
  });
  it("the last check before sending uses the borrow reason and refuses under the limit", async () => {
    const r = await confirmBeforeSend(async () => ({ now: "", after: "1.2", allowed: false }), LIMIT);
    expect(r).toEqual({ ok: false, reason: "This would take your health factor below 1.40. Borrow less or deposit more. Nothing was sent." });
  });
});

describe("parseAfterBody", () => {
  it("accepts a new borrower with no now", () => {
    expect(parseAfterBody({ hasLoan: false, now: "", after: "1.51", allowed: true })).toEqual({ now: "", after: "1.51", allowed: true });
  });
  it("is an error for a body of the wrong shape", () => {
    expect(parseAfterBody({ allowed: true })).toBe("error");
    expect(parseAfterBody(null)).toBe("error");
  });
});

describe("readBorrowAfter", () => {
  it("asks the page server with the deposit leg only when there is one", async () => {
    const urls: string[] = [];
    const fetcher = async (url: string) => {
      urls.push(url);
      return new Response(JSON.stringify({ now: "", after: "1.5", allowed: true }));
    };
    const addr = "0x000000000000000000000000000000000000dEaD";
    await readBorrowAfter(addr, 25n, { reserveId: 5, units: 7n }, undefined, fetcher);
    await readBorrowAfter(addr, 25n, null, undefined, fetcher);
    expect(urls).toEqual([
      `/api/after/${addr}?action=borrow&reserve=7&amount=25&depositReserve=5&depositAmount=7`,
      `/api/after/${addr}?action=borrow&reserve=7&amount=25`,
    ]);
  });
  it("is an error on a failed response", async () => {
    expect(await readBorrowAfter("0x000000000000000000000000000000000000dEaD", 1n, null, undefined, async () => new Response("{}", { status: 502 }))).toBe("error");
  });
});

import { parseBorrowInfo } from "./borrowApi";

describe("parseBorrowInfo", () => {
  const stock = { reserveId: 5, symbol: "NVDAc", decimals: 8, underlying: "0xb20000000000000000000078ee7ce2fE4908108C" };
  it("reads the rate and the stocks, each field in its own place", () => {
    const info = parseBorrowInfo({ drawnRateRay: "1", aprPercent: "3.33", stocks: [stock, { ...stock, reserveId: 6, symbol: "TSLAc", decimals: 9 }] });
    expect(info.aprPercent).toBe("3.33");
    expect(info.stocks[1]).toEqual({ reserveId: 6, symbol: "TSLAc", decimals: 9, underlying: stock.underlying });
  });
  it("refuses a rate that is not a percent with two decimals, and a bad stock", () => {
    expect(() => parseBorrowInfo({ aprPercent: "abc", stocks: [] })).toThrow();
    expect(() => parseBorrowInfo({ aprPercent: "3.33", stocks: [{ ...stock, underlying: "0x12" }] })).toThrow();
  });
});
