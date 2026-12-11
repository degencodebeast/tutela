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
      if (new URL(href).pathname === "/docs") {
        // Docs is a temporary redirect off the site: check the 307 and its address, and never follow it to the network.
        const redirect = await request.get(href, { maxRedirects: 0 });
        expect(redirect.status(), `${href} linked from ${start}`).toBe(307);
        expect(redirect.headers()["location"]).toBe("https://tutela-docs.gitbook.io/tutela");
        continue;
      }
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

test("start page: each link goes where its words say", async ({ page }) => {
  await page.goto("/");
  const head = page.getByRole("banner");
  const main = page.getByRole("main");
  const foot = page.getByRole("contentinfo");
  const nav = head.getByRole("navigation", { name: "Main" });
  const href = (scope: typeof main, name: string) => scope.getByRole("link", { name, exact: true });
  await expect(head.getByRole("link", { name: "Tutela, home" })).toHaveAttribute("href", "/");
  await expect(href(nav, "How it works")).toHaveAttribute("href", "#how");
  await expect(href(nav, "Check a loan")).toHaveAttribute("href", "#check");
  await expect(href(nav, "Verify")).toHaveAttribute("href", "/judge");
  await expect(href(head, "Open app")).toHaveAttribute("href", "/loan");
  await expect(href(main, "Check a loan")).toHaveAttribute("href", "#check");
  await expect(href(main, "Set up a guard")).toHaveAttribute("href", "/loan");
  await expect(href(main, "See a full receipt")).toHaveAttribute("href", "/judge?drill=receipt#drill");
  await expect(href(main, "Replay it on the Verify page")).toHaveAttribute("href", "/judge#drill");
  // The replay runs on the start page itself: a button, not a link.
  await expect(main.getByRole("button", { name: "Replay the test run" })).toBeVisible();
  // Read the contract shows only on a mainnet config with a deployed guard (the unit test checks its Basescan #code link).
  await expect(href(main, "Read the contract")).toHaveCount(0);
  await expect(main.locator("#verify")).toHaveCount(1);
  await expect(href(foot, "Docs")).toHaveAttribute("href", "/docs");
  await expect(href(foot, "Terms")).toHaveAttribute("href", "/terms");
  await expect(href(foot, "X")).toHaveAttribute("href", "https://x.com/use_tutela");

  await href(head, "Open app").click();
  await expect(page).toHaveURL(/\/loan$/);
  await expect(page.getByRole("heading", { name: "Connect your wallet to see your loan" })).toBeVisible();
  await page.goto("/");
  await href(nav, "Verify").click();
  await expect(page).toHaveURL(/\/judge$/);
});

test("the Verify page: Read the contract on Basescan goes to the guard's code", async ({ page }) => {
  await page.goto("/judge");
  await expect(page.getByRole("link", { name: "Read the contract on Basescan" })).toHaveAttribute("href", /^https:\/\/basescan\.org\/address\/0x[0-9a-fA-F]{40}#code$/);
});

test("the Terms page: Home goes to the start page; the region page links to Terms", async ({ page }) => {
  await page.goto("/terms");
  await expect(page.getByRole("link", { name: "Back" })).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("link", { name: "Home", exact: true })).toHaveAttribute("href", "/");
  await page.getByRole("main").getByRole("link", { name: "Home", exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await page.goto("/region");
  await expect(page.getByRole("main").getByRole("link", { name: "Terms", exact: true })).toHaveAttribute("href", "/terms");
});

test("the page nav: Your loan, Borrow, Verify, Check a loan, and Check a loan opens /health", async ({ page }) => {
  await page.goto("/health");
  const nav = page.getByRole("navigation", { name: "Pages" });
  await expect(nav.getByRole("link")).toHaveText(["Your loan", "Borrow", "Verify", "Check a loan"]);
  await expect(nav.getByRole("link", { name: "Check a loan" })).toHaveAttribute("aria-current", "page");
  await nav.getByRole("link", { name: "Borrow" }).click();
  await expect(page).toHaveURL(/\/borrow$/);
  await page.getByRole("navigation", { name: "Pages" }).getByRole("link", { name: "Check a loan" }).click();
  await expect(page).toHaveURL(/\/health$/);
});

test("the footer on every page carries Terms, X and the closed-regions line, with the same links as the start page", async ({ page, request }) => {
  const US = "Not available in the United States or in countries under US sanctions.";
  for (const start of [...pages, "/no-such-page-96"]) {
    await page.goto(start);
    const footer = page.locator("footer").last();
    // The plain Terms and region pages (for a blocked visitor) have no Docs link; every other page has it first.
    if (["/terms", "/region"].includes(start)) await expect(footer.getByRole("link", { name: "Docs", exact: true }), `no Docs on ${start}`).toHaveCount(0);
    else await expect(footer.getByRole("link", { name: "Docs", exact: true }), `Docs on ${start}`).toHaveAttribute("href", "/docs");
    await expect(footer.getByRole("link", { name: "Terms", exact: true }), `Terms on ${start}`).toHaveAttribute("href", "/terms");
    await expect(footer.getByRole("link", { name: "X", exact: true }), `X on ${start}`).toHaveAttribute("href", "https://x.com/use_tutela");
    await expect(footer, `closed-regions line on ${start}`).toContainText(US);
    await expect(footer, `Built on Base on ${start}`).toContainText("Built on Base");
    expect((await footer.getByRole("link", { name: "GitHub" }).count()) === 0 || (await footer.getByRole("link", { name: "GitHub" }).getAttribute("href"))?.startsWith("https://")).toBe(true);
  }
  expect((await request.get("/terms", { maxRedirects: 0 })).status()).toBe(200);
});

// The Aero link on the borrow page shows on mainnet pages only, so no fork spec can reach it: the exact link per stock is checked in app/borrow/[address]/BuyStock.test.tsx.
