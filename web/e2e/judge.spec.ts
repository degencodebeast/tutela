import { expect } from "@playwright/test";
import { test } from "./capture";
import mainnet from "../../config/deployments/mainnet.json";

// The deploy transaction of the guard in config/deployments/mainnet.json. The record holds no transaction hash, so it is named here, the same as in the page's unit tests.
const deployTx = "0xab34a562e619521e670964d98bed00954c1be98467bd0aab1460217b5c314949";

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

  // The deployed guard is the only mainnet value so far. Its source link shows twice (the quick check and the verify table), and the deploy
  // transaction once. Any other Basescan link is a placeholder or a stray, so the list must match exactly. A shown link is never a placeholder.
  const hrefs = await page.locator("main a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));
  const guardSource = `https://basescan.org/address/${mainnet.guard}#code`;
  expect(hrefs.filter((h) => h.includes("basescan.org")).sort()).toEqual([guardSource, guardSource, `https://basescan.org/tx/${deployTx}`].sort());
  for (const href of hrefs.filter((h) => h.startsWith("/"))) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
  for (const href of hrefs) expect(href, "no placeholder link").toMatch(/^(\/|https:\/\/)\S+$/);

  // Replay the drill, one step at a time, to the receipt.
  // Exact: the Verify in 2 minutes row quotes this label inside a longer sentence, so a substring match finds two elements.
  await expect(page.getByText("recorded on a Base mainnet fork at block 62,300,000", { exact: true })).toBeVisible();
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  for (let i = 2; i <= 5; i++) {
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByText(`Step ${i} of 5`)).toBeVisible();
  }
  await expect(page.getByText("Health factor after", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next step" })).toBeDisabled();
  await page.screenshot({ path: "../logs/judge-page.png", fullPage: true });
});
