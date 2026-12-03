import { describe, expect, it } from "vitest";
import { estimateSentence, estimateWad, parseEstimateBody } from "./estimateText";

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
