import { expect } from "@playwright/test";
import { test } from "./capture";
import { healthFactorInStagedRange } from "./stagedHealth";

// The weekend line on the health page of the local copy of Base. scripts/page-path.sh starts the API server with a fixed
// clock (Thanksgiving 2026, feeds paused, the Chainlink feeds about 17.5 h old) and a local stub for the perp price API
// (the recorded answer of 2026-12-02, with NVDA left out), so no outside call is made and the feeds are paused on any day the
// run happens. With TUTELA_VERIFY_NOW set to a weekday night the panel is the one live line instead (see the last test). The staged loan holds 10 NVDAc: with NVDA missing from the perp answer its estimate is the Chainlink 24/7
// price, and the other 7 stocks take the recorded perp mark.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";
const ALL = ["AAPLc", "AMZNc", "GOOGLc", "METAc", "MSFTc", "NVDAc", "TSLAc", "SPCXc"];
const RECORDED_TSLA_MARK = "$422.39";
// TUTELA_VERIFY_NOW is a second fixed clock for one verify run (a weekday night, feeds live). The tests that need the
// default paused clock skip then, and the live test runs.
const liveClock = Boolean(process.env.TUTELA_VERIFY_NOW);

test("on a weekday night the panel says the stock prices are live and shows no paused text or rows", async ({ page }) => {
  test.skip(!liveClock, "needs TUTELA_VERIFY_NOW on a weekday night");
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/health/${stagedBorrower}`);
  const panel = page.getByTestId("weekend-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toHaveText("Aave's stock prices are live.");
  await expect(panel).not.toContainText("paused");
  await expect(panel.getByTestId("weekend-row")).toHaveCount(0);
  await page.screenshot({ path: "../logs/weekend-live-page.png", fullPage: true });
});

test("the weekend panel lists all 8 stocks with both labels, the paused price, the estimate and its age", async ({ page }) => {
  test.skip(liveClock, "needs the paused default clock");
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/health/${stagedBorrower}`);
  const panel = page.getByTestId("weekend-panel");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("The US market is closed. Aave's stock prices are paused.");
  await expect(panel.getByText("Estimate from stock futures, not a stock trade.", { exact: true })).toBeVisible();
  await expect(panel.getByText("Futures prices lag during large moves.", { exact: true })).toBeVisible();
  const rows = panel.getByTestId("weekend-row");
  await expect(rows).toHaveCount(8);
  await expect(panel.getByText("in your loan")).toHaveCount(1);
  for (const symbol of ALL) await expect(rows.filter({ hasText: symbol })).toHaveCount(1);
  await expect(panel.getByTestId("weekend-estimate")).toHaveCount(8);
  await expect(panel.getByText("Aave's paused price")).toHaveCount(8);
  // A perp estimate is the recorded mark with its signed change from Aave's paused price, one decimal, fetched under a minute ago.
  const tsla = rows.filter({ hasText: "TSLAc" });
  await expect(tsla.getByTestId("weekend-estimate")).toHaveText(new RegExp(`^\\${RECORDED_TSLA_MARK} \\([−+]\\d+\\.\\d%\\)$`));
  await expect(tsla.getByTestId("weekend-age")).toHaveText("updated under 1 min ago");
  // The seven perp rows show "under 1 min"; the Chainlink row shows its update age in hours (about 17.5 h at the fixed clock).
  await expect(panel.getByText("updated under 1 min ago")).toHaveCount(7);
  await expect(panel.getByTestId("weekend-health-factor")).toHaveText(/^\d+\.\d{2}$/);
  // The existing margin line stays the only margin line; the panel links to it.
  await expect(panel.getByTestId("weekend-margin-link")).toHaveAttribute("href", "#margin-line");
  await expect(page.getByTestId("margin-line")).toHaveAttribute("id", "margin-line");
  await expect(page.getByText("Your loan can be liquidated if all your stock falls")).toHaveCount(1);
  await page.screenshot({ path: "../logs/weekend-page.png", fullPage: true });
});

test("the stub leaves NVDA out, so the held NVDAc shows the Chainlink 24/7 price with its age", async ({ page }) => {
  test.skip(liveClock, "needs the paused default clock");
  await page.goto(`/health/${stagedBorrower}`);
  const nvda = page.getByTestId("weekend-row").filter({ hasText: "NVDAc" });
  await expect(nvda).toContainText("in your loan");
  // A Chainlink price (the pinned block's NVDA answer, about $149.92) with a signed change, never the "no estimate" line.
  await expect(nvda.getByTestId("weekend-estimate")).toHaveText(/^\$\d{3}\.\d{2} \([−+]\d+\.\d%\)$/);
  // The fallback row names its source and shows the age in hours: 17.5 h is "updated 17 h ago".
  await expect(nvda.getByTestId("weekend-source")).toHaveText("Aave's price, no weekend trade");
  await expect(nvda.getByTestId("weekend-age")).toHaveText("updated 17 h ago");
  await expect(page.getByTestId("weekend-missing")).toHaveCount(0);
  await expect(page.getByTestId("weekend-health-factor")).toBeVisible();
});

test("the health factor at the estimate follows the held stock's estimate: it moves the way the price moves", async ({ page }) => {
  test.skip(liveClock, "needs the paused default clock");
  await page.goto(`/health/${stagedBorrower}`);
  const live = Number((await page.getByTestId("health-factor").textContent()) ?? "NaN");
  expect(healthFactorInStagedRange(live.toFixed(2))).toBe(true);
  const change = (await page.getByTestId("weekend-row").filter({ hasText: "in your loan" }).getByTestId("weekend-estimate").textContent()) ?? "";
  const atEstimate = Number((await page.getByTestId("weekend-health-factor").textContent()) ?? "NaN");
  // A fall in the only held stock lowers the health factor; a rise raises it. Both numbers are floored to two decimals.
  if (change.includes("−")) expect(atEstimate).toBeLessThanOrEqual(live);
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
