import { expect, test } from "@playwright/test";

// Seam 3, walking path on the local copy of Base. scripts/page-path.sh stages the loan, runs the keeper stub
// once and passes the loan address in STAGED_BORROWER.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";

test("an address typed on the start page opens its loan link with the health factor and the stub receipt", async ({
  page,
}) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  const loanUrl = new RegExp(`/loan/${stagedBorrower}$`, "i");
  await page.goto("/");
  // The dev server can reload the start page once after it connects (Fast Refresh), which empties the field and drops a
  // click that came just before. The wait is on the outcome, not on a delay: fill, check the field holds the address,
  // click, and expect the loan URL; if a reload got in the way, the whole step runs again.
  await expect(async () => {
    if (loanUrl.test(page.url())) return;
    const field = page.getByLabel("Loan address");
    await field.fill(stagedBorrower);
    await expect(field).toHaveValue(stagedBorrower, { timeout: 2000 });
    await page.getByRole("button", { name: "Check loan" }).click();
    await expect(page).toHaveURL(loanUrl, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });

  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expect(page.getByTestId("health-factor")).toHaveText("1.10");
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Stub receipt");
  await expect(receipt).toContainText("health factor 1.10");
  await expect(receipt).toContainText(/0x[0-9a-fA-F]{64}/);
  await page.screenshot({ path: "../logs/walking-path.png", fullPage: true });
});

test("an address with no loan shows the revert reason of protect", async ({ page }) => {
  await page.goto(`/loan/${noLoan}`);
  await expect(page.getByText("This address has no loan on the spoke.")).toBeVisible();
  await expect(page.getByTestId("revert-reason")).toContainText("NoLoan(");
});
