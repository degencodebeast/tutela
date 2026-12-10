import { expect } from "@playwright/test";
import { test } from "./capture";

// Every internal link on every page reaches its own page: the request answers 200 with no redirect, and a click-through
// ends on the link's own path (never on / for a link that is not /). The live fault: Your loan answered 307 to /.
// No wallet and no loan address are used, so only the pages that need neither are crawled.
const pages = ["/", "/health", "/loan", "/borrow", "/judge", "/terms", "/region"];

for (const start of pages) {
  test(`every internal link on ${start} reaches its own page`, async ({ page, request }) => {
    await page.goto(start);
    const hrefs = await page.evaluate(() =>
      Array.from(new Set(Array.from(document.querySelectorAll("a[href]")).map((a) => (a as HTMLAnchorElement).href).filter((h) => new URL(h).origin === location.origin))),
    );
    expect(hrefs.length).toBeGreaterThan(0);
    for (const href of hrefs) {
      const res = await request.get(href, { maxRedirects: 0 });
      expect(res.status(), `${href} linked from ${start}`).toBe(200);
      const wanted = new URL(href);
      await page.goto(href);
      const landed = new URL(page.url());
      expect(`${landed.pathname}${landed.search}`, `${href} linked from ${start} lands on its own page`).toBe(`${wanted.pathname}${wanted.search}`);
    }
  });
}

test("the logo is a link to the start page on every page", async ({ page }) => {
  for (const start of pages) {
    await page.goto(start);
    const logo = page.locator('a[href="/"]', { hasText: /^Tutela$/ }).first();
    await expect(logo, `logo link on ${start}`).toBeVisible();
  }
});

test("the logo on the region and Terms pages is a plain anchor and the pages run no script", async ({ request }) => {
  for (const p of ["/region", "/terms"]) {
    const html = await (await request.get(p)).text();
    expect(html).toMatch(/<a class="mark" href="\/">Tutela<\/a>/);
    expect(html).not.toMatch(/<script/i);
  }
});

test("Your loan with no wallet shows the wallet prompt and stays on /loan", async ({ page }) => {
  await page.goto("/loan");
  await expect(page.getByRole("heading", { name: "Connect your wallet to see your loan" })).toBeVisible();
  await expect(page.getByRole("main").getByRole("button", { name: "Connect wallet" })).toBeVisible();
  await expect(page.getByRole("link", { name: "Check a loan without a wallet" })).toHaveAttribute("href", "/health");
  expect(new URL(page.url()).pathname).toBe("/loan");
});

test("Set up a guard on the start page opens Your loan", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("link", { name: "Set up a guard" }).click();
  await expect(page).toHaveURL(/\/loan$/);
  await expect(page.getByRole("heading", { name: "Connect your wallet to see your loan" })).toBeVisible();
});

test("the page nav: Your loan, Borrow, Verify, Loan health, and Loan health opens /health", async ({ page }) => {
  await page.goto("/health");
  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav.getByRole("link")).toHaveText(["Your loan", "Borrow", "Verify", "Loan health"]);
  await expect(nav.getByRole("link", { name: "Loan health" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Borrow" }).click();
  await expect(page).toHaveURL(/\/borrow$/);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Loan health" }).click();
  await expect(page).toHaveURL(/\/health$/);
});

test("the footer on every page carries Terms, X and the closed-regions line, with the same links as the start page", async ({ page, request }) => {
  const US = "Not available in the United States or in countries under US sanctions.";
  for (const start of [...pages, "/no-such-page-96"]) {
    await page.goto(start);
    const footer = page.locator("footer").last();
    await expect(footer.getByRole("link", { name: "Terms", exact: true }), `Terms on ${start}`).toHaveAttribute("href", "/terms");
    await expect(footer.getByRole("link", { name: "X", exact: true }), `X on ${start}`).toHaveAttribute("href", "https://x.com/use_tutela");
    await expect(footer, `closed-regions line on ${start}`).toContainText(US);
    await expect(footer, `Built on Base on ${start}`).toContainText("Built on Base");
    expect((await footer.getByRole("link", { name: "GitHub" }).count()) === 0 || (await footer.getByRole("link", { name: "GitHub" }).getAttribute("href"))?.startsWith("https://")).toBe(true);
  }
  expect((await request.get("/terms", { maxRedirects: 0 })).status()).toBe(200);
});
