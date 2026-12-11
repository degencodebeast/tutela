import { describe, expect, it } from "vitest";
import { ageText, estimateText, heldWithoutEstimate, parseWeekendView, WEEKEND_LABELS } from "./weekend";

const closed = {
  address: "0x00000000000000000000000000000000000000a1",
  state: "paused",
  hasLoan: true,
  healthFactor: "2.01",
  healthFactorAtEstimate: "1.95",
  stocks: [
    { symbol: "NVDAc", aavePriceUsd: "180.00", estimatePriceUsd: "173.70", source: "perp", changePercent: "-3.5", held: true, ageSeconds: 7 },
    { symbol: "TSLAc", aavePriceUsd: "410.00", estimatePriceUsd: "422.39", source: "chainlink", changePercent: "3.0", held: false, ageSeconds: 4000 },
    { symbol: "AAPLc", aavePriceUsd: "250.00", estimatePriceUsd: null, source: "none", changePercent: null, held: true, ageSeconds: null },
  ],
};

describe("parseWeekendView", () => {
  it("reads paused feeds with its stocks and the health factor at the estimate", () => {
    const v = parseWeekendView(closed);
    expect(v).toMatchObject({ kind: "paused", healthFactorAtEstimate: "1.95" });
    if (v.kind !== "paused") throw new Error("kind");
    expect(v.stocks.map((s) => s.symbol)).toEqual(["NVDAc", "TSLAc", "AAPLc"]);
  });
  it("reads live feeds and the other states without stocks", () => {
    expect(parseWeekendView({ ...closed, state: "live", stocks: [] }).kind).toBe("live");
    expect(parseWeekendView({ ...closed, state: "no-calendar", stocks: [] }).kind).toBe("noCalendar");
    expect(parseWeekendView({ ...closed, hasLoan: false, stocks: [] }).kind).toBe("none");
  });
  it("keeps a missing health factor at the estimate as null", () => {
    const v = parseWeekendView({ ...closed, healthFactorAtEstimate: null });
    expect(v.kind === "paused" && v.healthFactorAtEstimate).toBeNull();
  });
  it("refuses an answer of the wrong shape", () => {
    expect(() => parseWeekendView(null)).toThrow();
    expect(() => parseWeekendView({ ...closed, state: "dusk" })).toThrow();
    expect(() => parseWeekendView({ ...closed, stocks: [{ symbol: "X" }] })).toThrow();
    expect(() => parseWeekendView({ ...closed, stocks: [{ ...closed.stocks[0], source: "oracle" }] })).toThrow();
  });
});

describe("estimateText", () => {
  it("shows a price with its signed change, using a real minus sign for a fall", () => {
    const v = parseWeekendView(closed);
    if (v.kind !== "paused") throw new Error("kind");
    const [nvda, tsla, aapl] = v.stocks;
    expect(estimateText(nvda!)).toBe("$173.70 (−3.5%)");
    expect(estimateText(tsla!)).toBe("$422.39 (+3.0%)");
    expect(estimateText(aapl!)).toBe("no weekend estimate for this stock");
  });
});

describe("labels", () => {
  it("are the spec words", () => {
    expect(WEEKEND_LABELS).toEqual(["This estimate uses stock futures, not real stock trades.", "It can be slow when prices move fast."]);
  });
});

describe("held, age and the stocks without an estimate", () => {
  it("reads the held flag and the age", () => {
    const v = parseWeekendView(closed);
    if (v.kind !== "paused") throw new Error("kind");
    expect(v.stocks.map((s) => [s.held, s.ageSeconds])).toEqual([
      [true, 7],
      [false, 4000],
      [true, null],
    ]);
  });
  it("refuses an age that is not a whole number of seconds", () => {
    expect(() => parseWeekendView({ ...closed, stocks: [{ ...closed.stocks[0], ageSeconds: -1 }] })).toThrow();
    expect(() => parseWeekendView({ ...closed, stocks: [{ ...closed.stocks[0], ageSeconds: "7" }] })).toThrow();
  });
  it("words the age in minutes", () => {
    expect(ageText(0)).toBe("updated under 1 min ago");
    expect(ageText(59)).toBe("updated under 1 min ago");
    expect(ageText(60)).toBe("updated 1 min ago");
    expect(ageText(7 * 60 + 59)).toBe("updated 7 min ago");
  });
  it("names the held stocks with no estimate, and only those", () => {
    const v = parseWeekendView(closed);
    if (v.kind !== "paused") throw new Error("kind");
    expect(heldWithoutEstimate(v.stocks)).toEqual(["AAPLc"]);
  });
});

describe("weekend guard line", () => {
  const base = { address: "0x1", hasLoan: true, state: "paused", healthFactor: "2.01", healthFactorAtEstimate: null, stocks: [], pauseEnd: "2026-12-07T01:00:00Z" };
  it("parses the guard fields and keeps a view without them", () => {
    const v = parseWeekendView({ ...base, guardCanAct: false, guardStopsAt: "2026-12-06T02:00:00Z" });
    expect(v.kind === "paused" && v.guard).toEqual({ canAct: false, stopsAt: "2026-12-06T02:00:00Z", resumesAt: "2026-12-07T01:00:00Z" });
    const old = parseWeekendView({ ...base, guardCanAct: null });
    expect(old.kind === "paused" && old.guard).toBeNull();
  });
});
