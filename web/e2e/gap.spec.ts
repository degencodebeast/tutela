import { readFileSync } from "node:fs";
import path from "node:path";
import { expect } from "@playwright/test";
import { test } from "./capture";

// The worst overnight gap panel on the health page. The numbers on screen must equal the committed result file that
// backend/cmd/gaphistory rebuilt from public Base data; the test reads that file and compares row by row.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";

type ResultStock = { symbol: string; historyFrom: string; percent: string; date: string; before: string; after: string };
const result = JSON.parse(readFileSync(path.join(__dirname, "../../backend/internal/gap/gap-history.json"), "utf8")) as {
  window: { text: string };
  stocks: ResultStock[];
};

test("the gap panel lists all 8 stocks with their worst gap, date and prices from the committed result", async ({ page }) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/health/${stagedBorrower}`);
  const panel = page.getByRole("region", { name: "Biggest overnight price move" });
  await expect(panel).toBeVisible();
  const rows = panel.getByTestId("gap-row");
  await expect(rows).toHaveCount(8);
  expect(result.stocks).toHaveLength(8);
  for (const [i, s] of result.stocks.entries()) {
    const row = rows.nth(i);
    const pct = Number(s.percent);
    await expect(row).toContainText(s.symbol);
    await expect(row.getByTestId("gap-percent")).toHaveText(Math.abs(pct).toFixed(2) + "% " + (pct < 0 ? "down" : "up"));
    await expect(row.getByTestId("gap-date")).toHaveText(s.date);
    await expect(row).toContainText("$" + s.before + " to $" + s.after);
  }
  await expect(panel).toContainText(result.window.text);
  await expect(panel).toContainText("Prices can move more than they have before.");
  // The staged loan holds NVDA only: one row is marked.
  await expect(panel.locator('[data-held="true"]')).toHaveCount(1);
  await expect(panel.locator('[data-held="true"]')).toContainText("NVDA");
  await page.screenshot({ path: "../logs/gap-page.png", fullPage: true });
});

test("an address with no loan still sees the gap panel, with no stock marked", async ({ page }) => {
  await page.goto("/health/" + noLoan);
  const panel = page.getByRole("region", { name: "Biggest overnight price move" });
  await expect(panel.getByTestId("gap-row")).toHaveCount(8);
  await expect(panel.locator('[data-held="true"]')).toHaveCount(0);
});
