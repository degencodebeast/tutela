import { describe, expect, it } from "vitest";
import { estimateKey, protectNeedUnits, estimatePath, estimateSentence, estimateWad, parseEstimateBody } from "./estimateText";

const body = { stockSymbol: "NVDAc", priceAtTrigger: "150.00", repayUsdc: "439.64", stockSold: "2.99540000", healthFactorAfter: "1.49", capped: false, mode: "fork" };

describe("parseEstimateBody", () => {
  it("reads the figures", () => {
    expect(parseEstimateBody(body)).toEqual({ kind: "ok", symbol: "NVDAc", priceAtTrigger: "150.00", repayUsdc: "439.64", stockSold: "2.99540000", healthFactorAfter: "1.49" });
  });
  it("reads a reason as no estimate", () => {
    expect(parseEstimateBody({ stockSymbol: "NVDAc", reason: "this address has no loan", capped: false })).toEqual({ kind: "none", reason: "this address has no loan" });
  });
  it("gives error for a body of the wrong shape", () => {
    expect(parseEstimateBody(null)).toEqual({ kind: "error" });
    expect(parseEstimateBody({ stockSymbol: "NVDAc", repayUsdc: "1" })).toEqual({ kind: "error" });
    expect(parseEstimateBody({ error: "chain read failed" })).toEqual({ kind: "error" });
  });
});

describe("estimateSentence", () => {
  const ok = parseEstimateBody(body);
  it("says estimate, the trigger, the most stock sold and the health factor it lands on, each in its own place", () => {
    expect(estimateSentence(ok, 115)).toBe("Estimate: if your loan falls to 1.15, the guard sells up to 2.9954 NVDAc and returns you to about 1.49. Aave's health math and a pool quote give this estimate; the real protect reads live prices.");
  });
  it("names the reason when there is no estimate", () => {
    expect(estimateSentence({ kind: "none", reason: "the loan stays above your trigger even if this stock falls to zero" }, 115)).toBe(
      "No estimate: the loan stays above your trigger even if this stock falls to zero.",
    );
  });
  it("says it is reading, and says it could not be read", () => {
    expect(estimateSentence({ kind: "reading" }, 115)).toBe("Reading the estimate.");
    expect(estimateSentence({ kind: "error" }, 115)).toBe("The estimate could not be read right now. Your limit above still holds.");
  });
});

describe("estimateWad", () => {
  it("writes hundredths as an 18-decimal integer string", () => {
    expect(estimateWad(115)).toBe("1150000000000000000");
    expect(estimateWad(161)).toBe("1610000000000000000");
  });
});

describe("the allowance is part of the question", () => {
  it("changes the key when only the allowance changes, so an older answer never shows for a new allowance", () => {
    expect(estimateKey(5, 115, 125, 1_000_000n)).not.toBe(estimateKey(5, 115, 125, 10_00000000n));
    expect(estimateKey(5, 115, 125, 1_000_000n)).not.toBe(estimateKey(5, 115, 125, null));
    expect(estimateKey(5, 115, 125, 7n)).toBe(estimateKey(5, 115, 125, 7n));
  });
  it("puts the allowance in token units into the request, and leaves it out when none is typed", () => {
    expect(estimatePath("0xabc", 5, 115, 125, 1_000_000n)).toBe("/api/estimate/0xabc?reserve=5&trigger=1150000000000000000&target=1250000000000000000&allowance=1000000");
    expect(estimatePath("0xabc", 5, 115, 125, null)).not.toContain("allowance");
  });
});

describe("protectNeedUnits", () => {
  it("turns the estimated stock sold into token units, and is null without a figure", () => {
    // The guard withdraws the need at the price floor, 2.5% under the quote: 2.9954 / 0.975 = 3.07220512..., rounded up.
    expect(protectNeedUnits(parseEstimateBody(body), 8)).toBe(307_220_513n);
    expect(protectNeedUnits({ kind: "reading" }, 8)).toBeNull();
    expect(protectNeedUnits({ kind: "error" }, 8)).toBeNull();
    expect(protectNeedUnits({ kind: "none", reason: "x" }, 8)).toBeNull();
  });
});
