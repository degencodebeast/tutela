import { expect } from "@playwright/test";
import { test } from "./capture";
import { expectReceiptHealthFactorAboveTrigger, expectStagedHealthFactor } from "./stagedHealth";

// Seam 3, walking path on the local copy of Base. scripts/page-path.sh stages two loans. The first (STAGED_BORROWER) stays
// at its staged health factor. The second (STAGED_PROTECTED) has the real guard on and the keeper protected it once.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const protectedBorrower = process.env.STAGED_PROTECTED ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";

test("an address typed on the start page opens its loan link with the health factor", async ({
  page,
}) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  // The address box opens the health page, which shows any wallet's loan.
  const loanUrl = new RegExp(`/health/${stagedBorrower}$`, "i");
  await page.goto("/");
  // The page can hydrate after the field is filled, which empties the field and drops a click that came just before.
  // The wait is on the outcome, not on a delay: fill, check the field holds the address, click, and expect the loan
  // URL; if hydration got in the way, the whole step runs again.
  await expect(async () => {
    if (loanUrl.test(page.url())) return;
    const field = page.getByRole("textbox", { name: "Wallet address" });
    await field.fill(stagedBorrower);
    await expect(field).toHaveValue(stagedBorrower, { timeout: 2000 });
    await page.getByRole("button", { name: "Check a loan" }).click();
    await expect(page).toHaveURL(loanUrl, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });

  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expectStagedHealthFactor(page.getByTestId("health-factor"));
  await expect(page.getByTestId("receipt")).toHaveCount(0);
});

test("a loan the keeper protected once on the real guard shows its receipt", async ({ page }) => {
  expect(protectedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/loan/${protectedBorrower}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Rescue receipt, run by");
  await expect(receipt).not.toContainText("Stub");
  await expectReceiptHealthFactorAboveTrigger(receipt);
  await expect(receipt).toContainText(/0x[0-9a-fA-F]{64}/);
  await page.screenshot({ path: "../logs/walking-path.png", fullPage: true });
});

test("an address with no loan has no protect line: there is nothing to protect", async ({ page }) => {
  await page.goto(`/loan/${noLoan}`);
  await expect(page.getByText("This wallet has no stock loan on Aave yet.")).toBeVisible();
  await expect(page.getByTestId("revert-reason")).toHaveCount(0);
  await expect(page.getByText("The guard can't step in right now.")).toHaveCount(0);
});
