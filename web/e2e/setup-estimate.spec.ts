import { expect } from "@playwright/test";
import { test } from "./capture";

// The setup estimate and the receipt fields on the page, on the local copy of Base (read only; the loan page controls spec that
// sends transactions runs after the read specs). scripts/page-path.sh stages a loan under STAGED_GUARD_BORROWER that has no rule
// yet, and one the keeper protected once under STAGED_PROTECTED. The fork label stays on the page ("Replay on a copy of Base").
const guardLoan = process.env.STAGED_GUARD_BORROWER ?? "";
const protectedLoan = process.env.STAGED_PROTECTED ?? "";

test("the setup form shows the full estimate sentence, labelled estimate, and the allowance changes it", async ({ page }) => {
  await page.goto(`/loan/${guardLoan}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  const estimate = page.getByTestId("setup-estimate");
  // Not "Loading the estimate.": the read has answered.
  await expect(estimate).toHaveText(
    /^Estimate: if your health factor drops to 1\.15, the guard sells up to \d+\.\d{2,8} NVDAc and brings your health factor to about 1\.\d\d\. Aave's health math and a pool quote give this estimate; the real protect reads live prices\.$/,
    { timeout: 30_000 },
  );
  await expect(page.getByText("estimate", { exact: true }).first()).toBeVisible();
  // The limit line beside it still says the allowance is the most it sells.
  await expect(page.getByTestId("rule-statement")).toContainText("sells at most 10 NVDAc");

  // 0.01 NVDAc is below one minimum slice: the guard cannot act, so the estimate sells nothing.
  await page.locator("#allowance").fill("0.01");
  await expect(estimate).toHaveText(/^No estimate: the guard cannot act at this allowance: it is below one minimum slice \(\d+\.\d{2,8} NVDAc\)\.$/, { timeout: 30_000 });
  await expect(estimate).not.toContainText("sells up to");
  await expect(page.getByTestId("rule-statement")).toContainText("sells at most 0.01 NVDAc");

  // A smaller allowance that still holds a slice gives an estimate that cannot sell more than it.
  await page.locator("#allowance").fill("1");
  await expect(estimate).toHaveText(/^Estimate: if your health factor drops to 1\.15, the guard sells up to (0\.\d+|1\.00) NVDAc and brings your health factor to about 1\.\d\d\./, { timeout: 30_000 });
  await page.screenshot({ path: "../logs/setup-estimate.png", fullPage: true });
});

test("a protected loan shows every receipt field and says the fork transaction has no Basescan page", async ({ page }) => {
  await page.goto(`/loan/${protectedLoan}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Receipt: protect by");
  await expect(receipt.getByTestId("receipt-field")).toHaveCount(15);
  for (const label of [
    "Borrower", "Stock", "Repaid", "Stock withdrawn", "Stock sold", "Stock returned", "USDC received", "Aave price", "Average pool price",
    "Minimum sale price", "Fee", "Tip", "Health factor before", "Health factor after", "Run by",
  ]) {
    await expect(receipt.getByTestId("receipt-field").filter({ has: page.getByText(label, { exact: true }) })).toHaveCount(1);
  }
  await expect(receipt.getByTestId("receipt-field").filter({ hasText: "Stock" }).first()).toContainText("NVDAc");
  await expect(receipt.getByTestId("receipt-no-basescan")).toHaveText("This test transaction ran on a copy of Base, not real money. It has no Basescan page.");
  await expect(receipt.getByTestId("receipt-basescan")).toHaveCount(0);
});
