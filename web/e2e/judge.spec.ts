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

// Labels in the judge page tables wrap only between words. A word of plain text (a header, a row label, a short cell word) must sit on one
// line; code and long hash-like strings may break anywhere. The page must not scroll sideways (a table may scroll inside its own plate).
for (const width of [390, 1440]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${width} px, ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme });

      test("no word of a table label is split across lines", async ({ page }, testInfo) => {
        await page.goto("/judge");
        await expect(page.getByRole("heading", { name: "Verify it yourself" })).toBeVisible();
        // Measure with the real font: a fallback font has other word widths and other line breaks.
        await page.evaluate(() => document.fonts.ready);
        const result = await page.evaluate(() => {
          const split: string[] = [];
          let firstColumnMin = Infinity;
          const tables = Array.from(document.querySelectorAll("table"));
          for (const [ti, table] of tables.entries()) {
            for (const cell of Array.from(table.querySelectorAll("th, td"))) {
              if (cell.matches("th")) firstColumnMin = Math.min(firstColumnMin, cell.getBoundingClientRect().width);
              const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
              for (let n = walker.nextNode(); n; n = walker.nextNode()) {
                if ((n.parentElement as HTMLElement).closest("code")) continue;
                // A link whose text is a file path or a name with a dot (a repository file) may break inside the path, like code.
                const link = (n.parentElement as HTMLElement).closest("a");
                if (link && /[/.]/.test(link.textContent ?? "")) continue;
                const text = n.textContent ?? "";
                // A hyphen is a place where a browser may break a line, so the words of a hyphenated name are checked apart.
                for (const m of text.matchAll(/[^\s-]+/g)) {
                  // A hash, address or path is allowed to break anywhere.
                  if (m[0].length > 24) continue;
                  const range = document.createRange();
                  range.setStart(n, m.index ?? 0);
                  range.setEnd(n, (m.index ?? 0) + m[0].length);
                  const lines = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
                  if (lines.size > 1) split.push(`table ${ti}: "${m[0]}" on ${lines.size} lines`);
                }
              }
            }
          }
          const root = document.documentElement;
          return { split, tableCount: tables.length, firstColumnMin, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
        });
        testInfo.annotations.push({ type: "narrowest label cell (px)", description: String(Math.round(result.firstColumnMin)) });
        console.log(`${width} ${colorScheme}: ${result.tableCount} tables, narrowest th ${Math.round(result.firstColumnMin)} px`);
        expect(result.tableCount, "every judge table is checked").toBeGreaterThanOrEqual(6);
        expect(result.split, "words split across lines").toEqual([]);
        expect(result.scrollWidth, "the page scrolls sideways").toBeLessThanOrEqual(result.clientWidth);
        await page.screenshot({ path: `../logs/judge-${width}-${colorScheme}.png`, fullPage: true });
      });
    });
  }
}
