import { describe, expect, it } from "vitest";
import { ruleStatement } from "./ruleStatement";

describe("ruleStatement", () => {
  it("states the bound from the rule: trigger, most stock sold, target, each in its own place", () => {
    expect(ruleStatement({ trigger: 118, target: 133, allowance: "7.5", symbol: "TSLAc" })).toBe(
      "If your health factor drops to 1.18, the guard repays some or all of your loan, sells at most 7.5 TSLAc, and brings your health factor to about 1.33, or repays the whole loan if it is small.",
    );
  });
  it("names the allowance as the limit even when it is not a valid amount yet", () => {
    expect(ruleStatement({ trigger: 115, target: 125, allowance: "", symbol: "NVDAc" })).toContain("sells at most your guard limit of NVDAc,");
  });
});
