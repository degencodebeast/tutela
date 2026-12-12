import { expect } from "@playwright/test";
import { test } from "./capture";
import { expectStagedHealthFactor, expectStagedMargin } from "./stagedHealth";

// The health page on the local copy of Base. scripts/page-path.sh stages the loan (10 NVDAc, health factor about 1.10)
// and passes its address in STAGED_BORROWER. No wallet is connected anywhere in this file.
const stagedBorrower = process.env.STAGED_BORROWER ?? "";
const noLoan = "0x000000000000000000000000000000000000dEaD";
const FOLD = 844;

test("an address typed on the health page shows health factor, liquidation price and the margin line", async ({ page }) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  const healthUrl = new RegExp(`/health/${stagedBorrower}$`, "i");
  await page.goto("/health");
  // The page can hydrate after the field is filled, which empties the field and drops a click that came just before.
  // The wait is on the outcome, not a delay: fill, check the field, click, expect the URL; if hydration got in the
  // way, the whole step runs again.
  await expect(async () => {
    if (healthUrl.test(page.url())) return;
    const field = page.getByRole("textbox", { name: "Wallet address" });
    await field.fill(stagedBorrower);
    await expect(field).toHaveValue(stagedBorrower, { timeout: 2000 });
    await page.getByRole("button", { name: "Check a loan" }).click();
    await expect(page).toHaveURL(healthUrl, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expectStagedHealthFactor(page.getByTestId("health-factor"));
  // This loan has no guard, so there is no trigger to compare with: no status plate.
  await expect(page.getByTestId("status")).toHaveCount(0);
  const row = page.getByTestId("stock-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("NVDAc");
  await expect(row).toContainText("10.00000000");
  await expectStagedMargin(page.getByTestId("liquidation-price"), page.getByTestId("margin-line"));
  await expect(page.getByTestId("collateral")).toHaveText(/^\$[\d,]+\.\d{2}$/);
  await expect(page.getByTestId("debt")).toHaveText(/^[\d,]+\.\d{2} USDC$/);
  await expect(page.getByRole("link", { name: "Your loan? Set up a guard" })).toHaveAttribute("href", `/loan/${stagedBorrower}`);
  const cta = page.getByRole("link", { name: "Your loan? Set up a guard" });
  const colors = await cta.evaluate((el) => ({ text: getComputedStyle(el).color, fill: getComputedStyle(el).backgroundColor }));
  expect(colors.text, "link text must differ from its fill").not.toBe(colors.fill);
  await page.screenshot({ path: "../logs/health-page.png", fullPage: true });
});

test("a link with the address loads that loan, and no page lists loans", async ({ page, request }) => {
  await page.goto(`/health/${stagedBorrower}`);
  await expectStagedHealthFactor(page.getByTestId("health-factor"));
  await expect(page.getByTestId("stock-row")).toHaveCount(1);
  await expect(page.getByText("We never list or rank loans.")).toBeVisible();
  for (const path of ["/api/health", "/api/loans"]) {
    const res = await request.get(path);
    expect(res.status(), path).not.toBe(200);
  }
  // A word where an address belongs is a plain message, never a list.
  await page.goto("/health/list");
  await expect(page.getByText("That isn't a Base wallet address.")).toBeVisible();
  await expect(page.getByTestId("stock-row")).toHaveCount(0);
});

test("the Your loan? Set up a guard link opens the loan page for the same address", async ({ page }) => {
  await page.goto(`/health/${stagedBorrower}`);
  await page.getByRole("link", { name: "Your loan? Set up a guard" }).click();
  await expect(page).toHaveURL(new RegExp(`/loan/${stagedBorrower}$`, "i"));
  await expectStagedHealthFactor(page.getByTestId("health-factor"));
});

test("an address with no loan says so", async ({ page }) => {
  await page.goto(`/health/${noLoan}`);
  await expect(page.getByText("This wallet has no stock loan on Aave yet.")).toBeVisible();
  await expect(page.getByTestId("health-factor")).toHaveCount(0);
});

test("text that is not an address gets a plain message", async ({ page }) => {
  await page.goto("/health/not-an-address");
  await expect(page.getByText("That isn't a Base wallet address.")).toBeVisible();
});

test("the response page never carries the RPC address or the API token", async ({ page }) => {
  await page.goto(`/health/${stagedBorrower}`);
  const html = await page.content();
  for (const name of ["TUTELA_SERVER_RPC_URL", "TUTELA_RPC_URL", "TUTELA_API_TOKEN"]) {
    const value = process.env[name];
    if (value) expect(html, name).not.toContain(value);
  }
  expect(html).not.toContain("127.0.0.1:8545");
});

// Fold rule (design check): at 390 x 844 the health factor and the Your loan? Set up a guard link end at or above 844 (this loan has no guard, so no status plate).
for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`fold rule at 390 px, ${colorScheme}`, () => {
    // The fixture's own page, so the failure capture records this test's requests.
    test.use({ viewport: { width: 390, height: FOLD }, colorScheme });
    test(`health factor and Your loan? Set up a guard sit above ${FOLD}`, async ({ page }) => {
      await page.goto(`/health/${stagedBorrower}`);
      await expect(page.getByTestId("health-factor")).toBeVisible();
      for (const locator of [
        page.getByTestId("health-factor"),
        page.getByRole("link", { name: "Your loan? Set up a guard" }),
      ]) {
        const box = await locator.boundingBox();
        expect(box, "box").not.toBeNull();
        expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(FOLD);
      }
      const scrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(scrollWidth).toBeLessThanOrEqual(390);
    });
  });
}

test("every control shows a 3 px focus ring", async ({ page }) => {
  await page.goto(`/health/${stagedBorrower}`);
  for (const target of [page.getByRole("textbox", { name: "Wallet address" }), page.getByRole("button", { name: "Check a loan" }), page.getByRole("link", { name: "Your loan? Set up a guard" })]) {
    // focus() waits only for the element to be attached, so wait for it to be shown first, then check that it holds focus. A failure then says which step broke.
    await expect(target).toBeVisible();
    await target.focus();
    await expect(target).toBeFocused();
    const outline = await target.evaluate((el) => {
      const s = getComputedStyle(el);
      return { width: s.outlineWidth, style: s.outlineStyle, offset: s.outlineOffset };
    });
    expect(outline).toEqual({ width: "3px", style: "solid", offset: "2px" });
  }
});

test("fonts come from this server: no request leaves localhost", async ({ page }) => {
  const outside: string[] = [];
  page.on("request", (req) => {
    const { hostname, protocol } = new URL(req.url());
    if (protocol.startsWith("http") && hostname !== "127.0.0.1" && hostname !== "localhost") outside.push(req.url());
  });
  const fonts: string[] = [];
  page.on("response", (res) => {
    if (res.url().endsWith(".woff2")) fonts.push(`${res.status()} ${new URL(res.url()).pathname}`);
  });
  await page.goto(`/health/${stagedBorrower}`);
  await expect(page.getByTestId("health-factor")).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  expect(outside).toEqual([]);
  expect(fonts.sort()).toEqual(["200 /fonts/Overpass-var-latin.woff2", "200 /fonts/OverpassMono-var-latin.woff2"]);
});
