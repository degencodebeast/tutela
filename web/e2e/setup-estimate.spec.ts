import { expect } from "@playwright/test";
import { test } from "./capture";

// The setup estimate and the receipt fields on the page, on the local copy of Base (read only; the loan page controls spec that
// sends transactions runs after the read specs). scripts/page-path.sh stages a loan under STAGED_GUARD_BORROWER that has no rule
// yet, and one the keeper protected once under STAGED_PROTECTED. The fork label stays on the page ("Replay on a copy of Base").
const guardLoan = process.env.STAGED_GUARD_BORROWER ?? "";
const protectedLoan = process.env.STAGED_PROTECTED ?? "";

test("the setup card says about how much the guard may sell, and the guard limit changes it", async ({ page }) => {
  await page.goto(`/loan/${guardLoan}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  const estimate = page.getByTestId("setup-estimate");
  // Not "Updating the estimate.": the read has answered.
  await expect(estimate).toHaveText(/^About \d+(\.\d{1,8})? NVDAc, at today's prices\. The real amount may differ\.$/, { timeout: 30_000 });
  await expect(page.getByRole("heading", { name: "How much it may sell" })).toBeVisible();
  // The line above it still says the guard limit is the most it uses.
  await expect(page.getByTestId("rule-statement")).toContainText("It can use up to 10 NVDAc.");

  // 0.01 NVDAc is below one minimum slice: the guard cannot act, so the estimate sells nothing.
  await page.locator("#allowance").fill("0.01");
  await expect(estimate).toHaveText(/^No estimate: the guard cannot act at this guard limit: it is below the smallest sale \(\d+\.\d{2,8} NVDAc\)\.$/, { timeout: 30_000 });
  await expect(estimate).not.toContainText("About");
  await expect(page.getByTestId("rule-statement")).toContainText("It can use up to 0.01 NVDAc.");

  // A smaller allowance that still holds a slice gives an estimate that cannot sell more than it.
  await page.locator("#allowance").fill("1");
  await expect(estimate).toHaveText(/^About (0\.\d+|1) NVDAc, at today's prices\./, { timeout: 30_000 });
  await page.screenshot({ path: "../logs/setup-estimate.png", fullPage: true });
});

test("a protected loan shows every receipt field and says the fork transaction has no Basescan page", async ({ page }) => {
  await page.goto(`/loan/${protectedLoan}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Rescue receipt, run by");
  await expect(receipt.getByTestId("receipt-field")).toHaveCount(15);
  for (const label of [
    "Borrower", "Stock", "Repaid", "Stock taken from the loan", "Stock sold", "Stock put back", "USDC from the sale", "Aave price", "Average pool price",
    "Minimum sale price", "Fee", "Tip", "Health factor before", "Health factor after", "Run by",
  ]) {
    await expect(receipt.getByTestId("receipt-field").filter({ has: page.getByText(label, { exact: true }) })).toHaveCount(1);
  }
  await expect(receipt.getByTestId("receipt-field").filter({ hasText: "Stock" }).first()).toContainText("NVDAc");
  await expect(receipt.getByTestId("receipt-no-basescan")).toHaveText("This was a test on a copy of Base. No real money moved, so Basescan doesn't have it.");
  await expect(receipt.getByTestId("receipt-basescan")).toHaveCount(0);
});
