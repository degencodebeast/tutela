import { describe, expect, it } from "vitest";
import { estimateText, parseWeekendView, WEEKEND_LABELS } from "./weekend";

const closed = {
  address: "0x00000000000000000000000000000000000000a1",
  state: "closed",
  hasLoan: true,
  healthFactor: "2.01",
  healthFactorAtEstimate: "1.95",
  stocks: [
    { symbol: "NVDAc", aavePriceUsd: "180.00", estimatePriceUsd: "173.70", source: "perp", changePercent: "-3.5" },
    { symbol: "TSLAc", aavePriceUsd: "410.00", estimatePriceUsd: "422.39", source: "chainlink", changePercent: "3.0" },
    { symbol: "AAPLc", aavePriceUsd: "250.00", estimatePriceUsd: null, source: "none", changePercent: null },
  ],
};

describe("parseWeekendView", () => {
  it("reads a closed market with its stocks and the health factor at the estimate", () => {
    const v = parseWeekendView(closed);
    expect(v).toMatchObject({ kind: "closed", healthFactorAtEstimate: "1.95" });
    if (v.kind !== "closed") throw new Error("kind");
    expect(v.stocks.map((s) => s.symbol)).toEqual(["NVDAc", "TSLAc", "AAPLc"]);
  });
  it("reads the open market and the other states without stocks", () => {
    expect(parseWeekendView({ ...closed, state: "open", stocks: [] }).kind).toBe("open");
    expect(parseWeekendView({ ...closed, state: "no-calendar", stocks: [] }).kind).toBe("noCalendar");
    expect(parseWeekendView({ ...closed, hasLoan: false, stocks: [] }).kind).toBe("none");
  });
  it("keeps a missing health factor at the estimate as null", () => {
    const v = parseWeekendView({ ...closed, healthFactorAtEstimate: null });
    expect(v.kind === "closed" && v.healthFactorAtEstimate).toBeNull();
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
    if (v.kind !== "closed") throw new Error("kind");
    const [nvda, tsla, aapl] = v.stocks;
    expect(estimateText(nvda!)).toBe("$173.70 (−3.5%)");
    expect(estimateText(tsla!)).toBe("$422.39 (+3.0%)");
    expect(estimateText(aapl!)).toBe("no weekend estimate for this stock");
  });
});

describe("labels", () => {
  it("are the spec words", () => {
    expect(WEEKEND_LABELS).toEqual(["estimate from perps, not a stock trade", "the perp price lags on large moves"]);
  });
});
