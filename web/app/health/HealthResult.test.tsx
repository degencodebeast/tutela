import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HealthResult } from "./HealthResult";
import { NoLoanCard } from "./NoLoanCard";

const address = "0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65";
const loan = {
  address,
  healthFactor: "1.31",
  healthFactorWad: 1_310_000_000_000_000_000n,
  collateralUsd: "1000.00",
  debtUsdc: "500.00",
  marginPercent: "12.5",
  stocks: [],
};
/** A guard on with the site's default rule, 1.15 to 1.25. */
const defaultRule = { triggerWad: 1_150_000_000_000_000_000n, targetWad: 1_250_000_000_000_000_000n };

describe("the health result", () => {
  const html = renderToStaticMarkup(<HealthResult loan={loan} dataLabel={null} guardDeployed />);
  it("calls a loan under its trigger Below trigger", () => {
    const low = renderToStaticMarkup(<HealthResult loan={{ ...loan, healthFactor: "1.10", healthFactorWad: 1_100_000_000_000_000_000n, guard: defaultRule }} dataLabel={null} guardDeployed />);
    expect(low).toMatch(/data-testid="status"[^>]*>[\s\S]*?Below trigger/);
    expect(low).not.toContain("Under trigger");
  });
  it("shows the short address in the well, with the full address on hover", () => {
    expect(html).toContain("0x15d3...6A65");
    expect(html).toContain(`title="${address}"`);
    expect(html).not.toMatch(/>0x15d34AAf54267DB7D7c367839AAf71A00a2C6A65</);
  });
  it("says what a fall of all stock together does, with no promise of survival", () => {
    const withStock = renderToStaticMarkup(
      <HealthResult loan={{ ...loan, stocks: [{ symbol: "NVDAc", amount: "5", priceUsd: "200.00", valueUsd: "1000.00", liquidation: { kind: "none" } }] }} dataLabel={null} guardDeployed />,
    );
    expect(withStock).toContain("If all the stock in this loan falls <strong>12.5%</strong> together, it can be liquidated.");
    expect(withStock).not.toContain("survives");
  });
  it("keeps the line about sharing only your own loan and shows no Share button before the browser is known to share", () => {
    expect(html).not.toContain("Only share a loan");
    expect(html).not.toMatch(/<button[^>]*>Share</);
  });
});

describe("the status plate follows the guard's rule", () => {
  const own = { triggerWad: 1_350_000_000_000_000_000n, targetWad: 1_400_000_000_000_000_000n };
  const at130 = { ...loan, healthFactor: "1.30", healthFactorWad: 1_300_000_000_000_000_000n };
  it("with a guard on at 1.35 to 1.40: 1.30 is Below trigger (Healthy under the defaults)", () => {
    const out = renderToStaticMarkup(<HealthResult loan={{ ...at130, guard: own }} dataLabel={null} guardDeployed />);
    expect(out).toMatch(/data-testid="status"[^>]*>[\s\S]*?Below trigger/);
  });
  it("with a guard on at 1.35 to 1.40: 1.38 is Near trigger", () => {
    const out = renderToStaticMarkup(<HealthResult loan={{ ...loan, healthFactor: "1.38", healthFactorWad: 1_380_000_000_000_000_000n, guard: own }} dataLabel={null} guardDeployed />);
    expect(out).toMatch(/data-testid="status"[^>]*>[\s\S]*?Near trigger/);
  });
  it("without a guard: no plate, even below the default trigger", () => {
    const out = renderToStaticMarkup(<HealthResult loan={{ ...loan, healthFactor: "1.10", healthFactorWad: 1_100_000_000_000_000_000n, guard: null }} dataLabel={null} guardDeployed />);
    expect(out).not.toContain('data-testid="status"');
    expect(out).not.toContain("Below trigger");
    expect(out).toContain('data-testid="health-factor"');
  });
});

describe("the rail's trigger and target", () => {
  const at154 = { ...loan, healthFactor: "1.54", healthFactorWad: 1_540_000_000_000_000_000n };
  it("with a guard on: the guard's own trigger and target, in the labels and the image text", () => {
    const out = renderToStaticMarkup(<HealthResult loan={{ ...at154, guard: { triggerWad: 1_350_000_000_000_000_000n, targetWad: 1_400_000_000_000_000_000n } }} dataLabel={null} guardDeployed />);
    expect(out).toContain("trigger 1.35");
    expect(out).toContain("target 1.40");
    expect(out).toContain("Trigger at 1.35, target at 1.40, health factor now 1.54.");
    expect(out).not.toContain("1.15");
    expect(out).not.toContain("1.25");
  });
  it("without a guard: no trigger and no target marks, and the image text names neither", () => {
    const out = renderToStaticMarkup(<HealthResult loan={{ ...at154, guard: null }} dataLabel={null} guardDeployed />);
    expect(out).toContain('class="t-rail"');
    expect(out).not.toContain("trigger 1.15");
    expect(out).not.toContain("target 1.25");
    expect(out).not.toContain('class="trip"');
    expect(out).not.toContain('class="tmark"');
    expect(out).toContain("Rail from 1.00 to 1.60. Liquidation at 1.00. Health factor now 1.54.");
  });
});

describe("the no-loan card", () => {
  it("says there is no loan and offers one real next step when the guard is deployed", () => {
    const html = renderToStaticMarkup(<NoLoanCard guardDeployed />);
    expect(html).toContain("This wallet has no stock loan on Aave yet.");
    expect(html).toMatch(/<a [^>]*href="\/borrow"[^>]*>Borrow against your stock<\/a>/);
  });
  it("for stock on Aave and no debt: says so, with the health factor No debt, never no stock loan", () => {
    const html = renderToStaticMarkup(<NoLoanCard guardDeployed noDebt />);
    expect(html).toContain("This wallet has stock on Aave and no debt.");
    expect(html).toMatch(/data-testid="health-factor"[^>]*>No debt</);
    expect(html).not.toContain("no stock loan");
  });
  it("without stock keeps the no-loan sentence and shows no health factor", () => {
    const html = renderToStaticMarkup(<NoLoanCard guardDeployed noDebt={false} />);
    expect(html).toContain("This wallet has no stock loan on Aave yet.");
    expect(html).not.toContain("health-factor");
  });
  it("offers no next step when no guard is deployed, because the borrow screen is not there", () => {
    expect(renderToStaticMarkup(<NoLoanCard guardDeployed={false} />)).not.toContain("/borrow");
  });
});

describe("the health result for Aave's no-debt value", () => {
  it("reads No debt, never the 78-digit number", () => {
    const out = renderToStaticMarkup(
      <HealthResult loan={{ ...loan, healthFactor: "115792089237316195423570985008687907853269984665640564039457.58", healthFactorWad: 2n ** 256n - 1n }} dataLabel={null} guardDeployed />,
    );
    expect(out).toContain("No debt");
    expect(out).not.toContain("115792089237316195423570985008687907853269984665640564039457");
  });
  it("shows no status plate and no trigger rail", () => {
    const out = renderToStaticMarkup(
      <HealthResult loan={{ ...loan, healthFactor: "115792089237316195423570985008687907853269984665640564039457.58", healthFactorWad: 2n ** 256n - 1n }} dataLabel={null} guardDeployed />,
    );
    expect(out).not.toContain('data-testid="status"');
    expect(out).not.toContain('class="t-rail"');
    const debt = renderToStaticMarkup(<HealthResult loan={{ ...loan, guard: defaultRule }} dataLabel={null} guardDeployed />);
    expect(debt).toContain('data-testid="status"');
    expect(debt).toContain('class="t-rail"');
  });
});
