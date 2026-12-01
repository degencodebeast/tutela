import { expect, test } from "@playwright/test";

// Route types against the real dev server, which runs proxy.ts.
// Host case:   VERCEL=1 npx playwright test e2e/site-block.spec.ts   (the test sends the header as the host would)
// Local case:  TUTELA_DEV_COUNTRY=US npx playwright test e2e/site-block.spec.ts
const onHost = process.env.VERCEL === "1";
const devCountry = process.env.TUTELA_DEV_COUNTRY;
const HEADER = "x-vercel-ip-country";
const loan = "/loan/0x000000000000000000000000000000000000dEaD";
const blockedText = "Tutela is not available in your region";

test.describe("a US visitor", () => {
  test.skip(!(onHost || devCountry === "US"), "needs VERCEL=1 or TUTELA_DEV_COUNTRY=US");
  const headers: Record<string, string> = onHost ? { [HEADER]: "US" } : {};

  test("gets the region page on a page route", async ({ request }) => {
    for (const p of ["/", loan]) {
      const res = await request.get(p, { headers });
      expect(res.status()).toBe(451);
      expect(await res.text()).toContain(blockedText);
    }
  });

  test("gets 403 on /api and on _next paths", async ({ request }) => {
    for (const p of ["/api/gate?action=repay", "/_next/static/chunks/nope.js", "/_next/image?url=%2Fx.png&w=64&q=75"]) {
      expect((await request.get(p, { headers })).status()).toBe(403);
    }
  });

  test("can load the region page and the Terms page, with no script or build asset", async ({ request }) => {
    for (const p of ["/region", "/terms"]) {
      const res = await request.get(p, { headers });
      expect(res.status()).toBe(200);
      const html = await res.text();
      expect(html).not.toMatch(/<script|_next\//);
    }
    const region = await (await request.get("/region", { headers })).text();
    expect(region).toContain('href="/terms"');
    expect(await (await request.get("/terms", { headers })).text()).toContain("not insurance");
  });

  test("shows the region page in a browser", async ({ page }) => {
    await page.setExtraHTTPHeaders(headers);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: blockedText })).toBeVisible();
    await page.getByRole("link", { name: "Terms" }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await page.goBack();
    await page.screenshot({ path: "../logs/region-page.png", fullPage: true });
  });
});

test.describe("a non-US visitor", () => {
  test.skip(!(onHost || devCountry === "DE"), "needs VERCEL=1 or TUTELA_DEV_COUNTRY=DE");
  const headers: Record<string, string> = onHost ? { [HEADER]: "DE" } : { [HEADER]: "US" }; // off the host the US header must not count

  test("is allowed on page and api routes, and _next paths reach the framework", async ({ request }) => {
    expect((await request.get("/", { headers })).status()).toBe(200);
    expect((await request.get("/api/gate?action=repay", { headers })).status()).toBe(200);
    expect((await request.get("/_next/static/chunks/nope.js", { headers })).status()).not.toBe(403);
  });
});

test("on the host a missing header fails closed", async ({ request }) => {
  test.skip(!onHost, "needs VERCEL=1");
  const res = await request.get("/");
  expect(res.status()).toBe(451);
});
