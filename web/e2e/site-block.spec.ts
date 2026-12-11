import { expect } from "@playwright/test";
import { test } from "./capture";
import { webBaseUrl } from "../lib/webPort";

// Route types against the built app served by `next start`, which runs proxy.ts.
// Host case:   VERCEL=1 npx playwright test e2e/site-block.spec.ts   (the test sends the header as the host would)
// Local case:  TUTELA_DEV_COUNTRY=US npx playwright test e2e/site-block.spec.ts
const onHost = process.env.VERCEL === "1";
const devCountry = process.env.TUTELA_DEV_COUNTRY;
const HEADER = "x-vercel-ip-country";
const loan = "/loan/0x000000000000000000000000000000000000dEaD";
const borrow = "/borrow/0x000000000000000000000000000000000000dEaD";
const blockedText = "Tutela is not available in your region";

test.describe("a US visitor", () => {
  test.skip(!(onHost || devCountry === "US"), "needs VERCEL=1 or TUTELA_DEV_COUNTRY=US");
  const headers: Record<string, string> = onHost ? { [HEADER]: "US" } : {};

  test("gets the region page on a page route", async ({ request }) => {
    for (const p of ["/", loan, "/loan", "/borrow", borrow]) {
      const res = await request.get(p, { headers });
      expect(res.status()).toBe(451);
      expect(await res.text()).toContain(blockedText);
    }
  });

  test("gets 403 on /api and on _next paths", async ({ request }) => {
    for (const p of [
      "/api/gate?action=repay",
      "/api/after/0x000000000000000000000000000000000000dEaD?action=borrow&reserve=7&amount=1",
      "/_next/static/chunks/nope.js", "/_next/image?url=%2Fx.png&w=64&q=75",
    ]) {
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
    const termsHtml = await (await request.get("/terms", { headers })).text();
    expect(termsHtml).toContain("not insurance");
    expect(termsHtml).toContain("up to 2.5% below");
    expect(termsHtml).toContain("at most 0.1% of the amount repaid");
    expect(termsHtml).toContain("at most 2% of the amount repaid");
    expect(termsHtml).not.toMatch(/draft/i);
  });

  test("a link-preview bot gets the region page with the preview tags and status 200 on the shared links, and nothing else", async ({ request }) => {
    const bot = { ...headers, "user-agent": "Twitterbot/1.0" };
    for (const p of ["/", "/health"]) {
      const res = await request.get(p, { headers: bot });
      expect(res.status(), p).toBe(200);
      const html = await res.text();
      expect(html).toContain(blockedText);
      expect(html).toContain('<meta name="twitter:card" content="summary_large_image">');
      expect(html).toContain('<meta property="og:image" content="https://usetutela.xyz/og.png">');
      expect(html).not.toMatch(/<script|_next\//);
    }
    // No app page, no _next file, no API: refused as for a person.
    for (const p of [loan, "/borrow", "/health/0x000000000000000000000000000000000000dEaD"]) expect((await request.get(p, { headers: bot })).status(), p).toBe(451);
    for (const p of ["/api/gate?action=repay", "/_next/static/chunks/nope.js"]) expect((await request.get(p, { headers: bot })).status(), p).toBe(403);
    // The preview image loads from a blocked region.
    const image = await request.get("/og.png", { headers: bot });
    expect(image.status()).toBe(200);
    expect(image.headers()["content-type"]).toContain("image/png");
    // A person on the same page still gets 451.
    expect((await request.get("/", { headers })).status()).toBe(451);
  });

  test("makes no request besides the page itself on the region and Terms pages", async ({ page }) => {
    await page.setExtraHTTPHeaders(headers);
    for (const p of ["/region", "/terms"]) {
      const urls: string[] = [];
      page.on("request", (r) => urls.push(r.url()));
      await page.goto(p);
      await page.waitForLoadState("networkidle");
      page.removeAllListeners("request");
      expect(urls).toEqual([`${webBaseUrl(process.env.TUTELA_WEB_PORT)}${p}`]);
    }
  });

  test("shows the region page in a browser", async ({ page }) => {
    await page.setExtraHTTPHeaders(headers);
    await page.goto("/");
    await expect(page.getByRole("heading", { name: blockedText })).toBeVisible();
    // The region page footer carries a Terms link too, like every page: click the one in the page text.
    await page.getByRole("main").getByRole("link", { name: "Terms" }).click();
    await expect(page).toHaveURL(/\/terms$/);
    await page.screenshot({ path: "../logs/terms-page.png", fullPage: true });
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

test("on the host a missing, empty or junk header fails closed with the unconfirmed text", async ({ request }) => {
  test.skip(!onHost, "needs VERCEL=1");
  const cases: Record<string, string>[] = [{}, { [HEADER]: "" }, { [HEADER]: "junk" }];
  for (const headers of cases) {
    const res = await request.get("/", { headers });
    expect(res.status()).toBe(451);
    const html = await res.text();
    expect(html).toContain("We could not confirm your location");
  }
});

test("on the host a sanctioned place gets the normal region text", async ({ request }) => {
  test.skip(!onHost, "needs VERCEL=1");
  const cases: Record<string, string>[] = [
    { [HEADER]: "IR" },
    { [HEADER]: "UA", "x-vercel-ip-country-region": "43" },
    { [HEADER]: "UA", "x-vercel-ip-country-region": "UA-14" },
  ];
  for (const headers of cases) {
    const res = await request.get("/", { headers });
    expect(res.status()).toBe(451);
    expect(await res.text()).toContain(blockedText);
  }
  const open = await request.get("/", { headers: { [HEADER]: "UA", "x-vercel-ip-country-region": "30" } });
  expect(open.status()).toBe(200);
  for (const region of [undefined, "", "<x>", "43,40"]) {
    const headers: Record<string, string> = { [HEADER]: "UA" };
    if (region !== undefined) headers["x-vercel-ip-country-region"] = region;
    const res = await request.get("/", { headers });
    expect(res.status()).toBe(451);
    expect(await res.text()).toContain("We could not confirm your region");
  }
});

test("a Ukrainian visitor with no readable region sees the region text", async ({ page }) => {
  test.skip(devCountry !== "UA" || process.env.TUTELA_DEV_REGION !== undefined, "needs TUTELA_DEV_COUNTRY=UA and no TUTELA_DEV_REGION");
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "We could not confirm your region" })).toBeVisible();
  await page.screenshot({ path: "../logs/region-unconfirmed.png", fullPage: true });
});
