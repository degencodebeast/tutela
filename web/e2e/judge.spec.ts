import { expect } from "@playwright/test";
import { test } from "./capture";

// The judge page on the built app. It needs no wallet and no loan. Every link on it must answer 200; every label must be on the page.
test("the judge page shows every README row, each label, and links that resolve", async ({ page }) => {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { name: "Verify it yourself" })).toBeVisible();
  await expect(page.locator("[data-verify-row]")).toHaveCount(10);
  await expect(page.getByText("Guard address and verified source")).toBeVisible();
  await expect(page.getByText("market replay, Sep 1 to Nov 30, 12 weekends; weekend news risk not measured")).toBeVisible();
  await expect(page.getByText("Replay on a copy of Base").first()).toBeVisible();
  await expect(page.getByRole("heading", { name: "builder test" })).toBeVisible();
  await expect(page.getByText("All 47 Base liquidations from 2026-09-25 to 2026-11-20 fell on weekdays")).toBeVisible();

  // No mainnet value exists yet, so no Basescan link may show. A shown link must never be a placeholder.
  const hrefs = await page.locator("main a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));
  expect(hrefs.filter((h) => h.includes("basescan.org"))).toEqual([]);
  for (const href of hrefs.filter((h) => h.startsWith("/"))) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
  for (const href of hrefs) expect(href, "no placeholder link").toMatch(/^(\/|https:\/\/)\S+$/);

  // Replay the drill, one step at a time, to the receipt.
  await expect(page.getByText("recorded on a Base mainnet fork at block 62,300,000")).toBeVisible();
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  for (let i = 2; i <= 5; i++) {
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByText(`Step ${i} of 5`)).toBeVisible();
  }
  await expect(page.getByText("Health factor after")).toBeVisible();
  await expect(page.getByRole("button", { name: "Next step" })).toBeDisabled();
  await page.screenshot({ path: "../logs/judge-page.png", fullPage: true });
});
