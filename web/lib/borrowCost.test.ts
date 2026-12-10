import { describe, expect, it } from "vitest";
import { costRows } from "./borrowCost";

describe("costRows: the cost box of the borrow screen", () => {
  const rows = costRows({ aprPercent: "3.33", limits: { bandCeilingBps: 250, feeBps: 10, tipMaxBps: 25 } });
  it("shows the Aave rate as a variable yearly rate that can change", () => {
    expect(rows[0]).toEqual({ label: "Aave borrow rate", value: "3.33% a year", note: "Variable. It can change." });
  });
  it("shows the fee and the tip each from its own limit, so a swap fails", () => {
    expect(rows[1]).toEqual({ label: "Tutela fee", value: "0.1% of the amount repaid", note: null });
    expect(rows[2]).toEqual({ label: "Protect tip", value: "up to 0.25% of the amount repaid", note: null });
  });
  it("has exactly three rows", () => {
    expect(rows).toHaveLength(3);
  });
});
