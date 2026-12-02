import { expect, test } from "@playwright/test";
import { healthFactorInStagedRange } from "./stagedHealth";

// The weekend line on the health page of the local copy of Base. scripts/page-path.sh starts the API server with a fixed
// Saturday clock and a local stub for the perp price API (the recorded answer of 2026-12-02), so no outside call is made
// and the market is closed on any day the run happens. The staged loan holds 10 NVDAc; the recorded NVDA mark is 156.26.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";
const RECORDED_NVDA_MARK = "$156.26";

test("the weekend panel shows both labels, the frozen price, the perp estimate and the health factor at the estimate", async ({ page }) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/health/${stagedBorrower}`);
  const panel = page.getByTestId("weekend-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("The US market is closed.");
  await expect(panel.getByText("estimate from perps, not a stock trade", { exact: true })).toBeVisible();
  await expect(panel.getByText("the perp price lags on large moves", { exact: true })).toBeVisible();
  // All 8 stocks are listed; the staged loan holds one of them. The stub answers for all 8, so each row has an estimate.
  const rows = panel.getByTestId("weekend-row");
  await expect(rows).toHaveCount(8);
  await expect(panel.getByText("in your loan")).toHaveCount(1);
  for (const symbol of ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"]) {
    await expect(rows.filter({ hasText: symbol })).toHaveCount(1);
  }
  await expect(panel.getByTestId("weekend-estimate")).toHaveCount(8);
  await expect(panel.getByText("Aave's frozen price")).toHaveCount(8);
  // The age of each estimate, in minutes (the perp mark is at most 30 s old: "under 1 min").
  await expect(panel.getByTestId("weekend-age")).toHaveText(Array(8).fill("updated under 1 min ago"));
  // The estimate of the held stock is the recorded perp mark and its signed change from Aave's frozen price, one decimal.
  const nvda = rows.filter({ hasText: "NVDAc" });
  await expect(nvda).toContainText("in your loan");
  await expect(nvda.getByTestId("weekend-estimate")).toHaveText(new RegExp(`^\\${RECORDED_NVDA_MARK} \\([−+]\\d+\\.\\d%\\)$`));
  await expect(panel.getByTestId("weekend-missing")).toHaveCount(0);
  // The loan holds only NVDAc and its estimate exists, so the health factor at the estimate is shown. Its value moves with the
  // real Aave price at the pinned block, so the check is its form; the value itself is proved by the Go tests.
  await expect(panel.getByTestId("weekend-health-factor")).toHaveText(/^\d+\.\d{2}$/);
  // The existing margin line stays the only margin line; the panel links to it.
  const link = panel.getByTestId("weekend-margin-link");
  await expect(link).toHaveAttribute("href", "#margin-line");
  await expect(page.getByTestId("margin-line")).toHaveAttribute("id", "margin-line");
  await expect(page.getByText("Your loan survives a fall of")).toHaveCount(1);
  await page.screenshot({ path: "../logs/weekend-page.png", fullPage: true });
});

test("the health factor at the estimate follows the estimate: it differs from the live one in the direction of the price move", async ({ page }) => {
  await page.goto(`/health/${stagedBorrower}`);
  const live = Number((await page.getByTestId("health-factor").textContent()) ?? "NaN");
  expect(healthFactorInStagedRange(String(live.toFixed(2)))).toBe(true);
  const change = (await page.getByTestId("weekend-row").filter({ hasText: "in your loan" }).getByTestId("weekend-estimate").textContent()) ?? "";
  const atEstimate = Number((await page.getByTestId("weekend-health-factor").textContent()) ?? "NaN");
  const fell = change.includes("−");
  // A fall in the only stock lowers the health factor; a rise raises it. Both numbers are floored to two decimals.
  if (fell) expect(atEstimate).toBeLessThanOrEqual(live);
  else expect(atEstimate).toBeGreaterThanOrEqual(live);
});

test("an address with no loan has no weekend panel", async ({ page }) => {
  await page.goto(`/health/${noLoan}`);
  await expect(page.getByText("This address has no loan on the Aave V4 stock market on Base.")).toBeVisible();
  await expect(page.getByTestId("weekend-panel")).toHaveCount(0);
});

test("the page never carries the perp stub address or the API token", async ({ page }) => {
  await page.goto(`/health/${stagedBorrower}`);
  await expect(page.getByTestId("weekend-panel")).toBeVisible();
  const html = await page.content();
  const stub = process.env.TUTELA_PERP_API_URL;
  if (stub) expect(html).not.toContain(stub);
  expect(html).not.toMatch(/127\.0\.0\.1:87\d\d/);
  expect(html).not.toContain("hyperliquid");
  const token = process.env.TUTELA_API_TOKEN;
  if (token) expect(html).not.toContain(token);
});

test("no request leaves for a perp price API from the browser", async ({ page }) => {
  const seen: string[] = [];
  page.on("request", (req) => seen.push(req.url()));
  await page.goto(`/health/${stagedBorrower}`);
  await expect(page.getByTestId("weekend-panel")).toBeVisible();
  expect(seen.filter((u) => /hyperliquid|trade\.xyz|\/info$/.test(u))).toEqual([]);
});
