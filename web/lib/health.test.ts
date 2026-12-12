import { describe, expect, it } from "vitest";
import { groupThousands, NOT_AN_ADDRESS_TEXT, parseHealthView, railPercent, statusOf } from "./health";

const WAD = 10n ** 18n;

describe("statusOf (the guard's own trigger and target)", () => {
  const rule = { triggerWad: 115n * WAD / 100n, targetWad: 125n * WAD / 100n };
  it("is under trigger below 1.15, near trigger from 1.15 up to 1.25, healthy from 1.25", () => {
    expect(statusOf(1_149_999_999_999_999_999n, rule)).toBe("under");
    expect(statusOf(115n * WAD / 100n, rule)).toBe("near");
    expect(statusOf(1_249_999_999_999_999_999n, rule)).toBe("near");
    expect(statusOf(125n * WAD / 100n, rule)).toBe("healthy");
  });
  it("uses the unrounded value: 1.2496 shows as 1.25 but is still near trigger", () => {
    expect(statusOf(1_249_600_000_000_000_000n, rule)).toBe("near");
  });
  it("follows a rule of 1.35 to 1.40: 1.30 is under, 1.38 near, 1.40 healthy", () => {
    const own = { triggerWad: 135n * WAD / 100n, targetWad: 140n * WAD / 100n };
    expect(statusOf(130n * WAD / 100n, own)).toBe("under");
    expect(statusOf(138n * WAD / 100n, own)).toBe("near");
    expect(statusOf(140n * WAD / 100n, own)).toBe("healthy");
  });
});

describe("railPercent (rail from 1.00 to 1.60)", () => {
  it("maps 1.00 to 0, 1.60 to 100 and clamps outside", () => {
    expect(railPercent(WAD)).toBe(0);
    expect(railPercent(160n * WAD / 100n)).toBe(100);
    expect(railPercent(WAD / 2n)).toBe(0);
    expect(railPercent(3n * WAD)).toBe(100);
    expect(railPercent(130n * WAD / 100n)).toBeCloseTo(50, 5);
  });
});

describe("groupThousands", () => {
  it("groups the whole part and keeps the decimals", () => {
    expect(groupThousands("1800.00")).toBe("1,800.00");
    expect(groupThousands("1234567.5")).toBe("1,234,567.5");
    expect(groupThousands("999.99")).toBe("999.99");
    expect(groupThousands("10.00000000")).toBe("10.00000000");
  });
});

const loanBody = {
  address: "0x000000000000000000000000000000000000dEaD", mode: "fork", label: "Replay on a copy of Base", hasLoan: true,
  healthFactor: "1.20", healthFactorWad: "1200000000000000000", collateralUsd: "1800.00", debtUsdc: "1050.00", marginPercent: "16.6",
  stocks: [
    { symbol: "NVDAc", amount: "10.00000000", priceUsd: "180.00", valueUsd: "1800.00", liquidationPriceUsd: "150.00", dropPercent: "16.6", liquidationReached: false, noSingleStockLiquidation: false },
    { symbol: "AAPLc", amount: "4.00000000", priceUsd: "250.00", valueUsd: "1000.00", liquidationPriceUsd: null, dropPercent: null, liquidationReached: false, noSingleStockLiquidation: true },
    { symbol: "TSLAc", amount: "1.00000000", priceUsd: "400.00", valueUsd: "400.00", liquidationPriceUsd: "410.00", dropPercent: "0.0", liquidationReached: true, noSingleStockLiquidation: false },
  ],
};

describe("parseHealthView", () => {
  it("parses a loan into variants for each stock's liquidation state", () => {
    const view = parseHealthView(loanBody);
    if (view.kind !== "loan") throw new Error("want a loan");
    expect(view.healthFactorWad).toBe(1_200_000_000_000_000_000n);
    expect(view.marginPercent).toBe("16.6");
    expect(view.stocks.map((s) => s.liquidation.kind)).toEqual(["price", "none", "reached"]);
    expect(view.stocks[0]?.liquidation).toEqual({ kind: "price", priceUsd: "150.00", dropPercent: "16.6" });
  });
  it("parses the guard's own trigger and target, and none without a guard", () => {
    const on = parseHealthView({ ...loanBody, guardTriggerWad: "1350000000000000000", guardTargetWad: "1400000000000000000" });
    if (on.kind !== "loan") throw new Error("want a loan");
    expect(on.guard).toEqual({ triggerWad: 1_350_000_000_000_000_000n, targetWad: 1_400_000_000_000_000_000n });
    const off = parseHealthView({ ...loanBody, guardTriggerWad: null, guardTargetWad: null });
    if (off.kind !== "loan") throw new Error("want a loan");
    expect(off.guard).toBeNull();
  });
  it("parses an address with no loan", () => {
    const view = parseHealthView({ address: loanBody.address, mode: "fork", hasLoan: false, healthFactor: null, stocks: [] });
    expect(view.kind).toBe("noLoan");
  });
  it("parses stock on Aave with no debt as no debt, not as no loan", () => {
    const view = parseHealthView({ address: loanBody.address, mode: "fork", hasLoan: false, hasCollateral: true, healthFactor: null, stocks: [] });
    expect(view).toEqual({ kind: "noDebt", address: loanBody.address });
  });
  it("throws on a malformed body instead of guessing", () => {
    expect(() => parseHealthView({ hasLoan: true })).toThrow();
    expect(() => parseHealthView({ ...loanBody, healthFactorWad: "1.2" })).toThrow();
    expect(() => parseHealthView({ ...loanBody, stocks: [{ symbol: "X" }] })).toThrow();
    expect(() => parseHealthView(null)).toThrow();
  });
});

describe("the words for a typed value that is not an address", () => {
  it("say what an address looks like", () => {
    expect(NOT_AN_ADDRESS_TEXT).toBe("That isn't a Base wallet address. It should start with 0x, followed by 40 characters.");
  });
});
