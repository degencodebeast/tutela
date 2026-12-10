import { expect } from "@playwright/test";
import { test } from "./capture";
import mainnet from "../../config/deployments/mainnet.json";

// The Verify page on the built app. It needs no wallet and no loan. The commands and hashes now live in docs/technical-checks.md.
test("the Verify page is short and plain, links resolve, and the test run replays to its receipt", async ({ page }) => {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { level: 1, name: "Verify it yourself" })).toBeVisible();
  await expect(page.getByText("You can check Tutela in about 2 minutes. Here is what to look at.")).toBeVisible();
  for (const h of ["Verify in 2 minutes", "With and without the guard", "Replay the test run", "What the owner can and can’t do", "Known limits"]) {
    await expect(page.getByRole("heading", { level: 2, name: h })).toBeVisible();
  }
  await expect(page.locator("main li.tv-step")).toHaveCount(4);
  await expect(page.locator("main table")).toHaveCount(0);

  // The two cases come from one recorded run.
  await expect(page.getByText("0.93", { exact: true })).toBeVisible();
  await expect(page.getByText("Liquidated", { exact: true })).toBeVisible();
  await expect(page.getByText("1.06", { exact: true })).toBeVisible();
  await expect(page.getByText("Still open", { exact: true })).toBeVisible();
  await expect(page.getByText("Replay on a copy of Base", { exact: true })).toHaveCount(2);

  // One Basescan link: the deployed guard's source. No transaction link (the mainnet protect has not run). The GitHub block is hidden while the repository is private.
  const hrefs = await page.locator("main a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));
  expect(hrefs.filter((h) => h.includes("basescan.org"))).toEqual([`https://basescan.org/address/${mainnet.guard}#code`]);
  await expect(page.getByText("Mainnet protect: not yet.")).toBeVisible();
  await expect(page.getByText("Technical checks")).toHaveCount(0);
  for (const href of hrefs.filter((h) => h.startsWith("/"))) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
  for (const href of hrefs) expect(href, "no placeholder link").toMatch(/^(\/|https:\/\/)\S+$/);

  // Replay the test run, one step at a time, to the receipt. The button is a real control: it opens the steps.
  await expect(page.getByText("Step 1 of 5")).toHaveCount(0);
  await page.getByRole("button", { name: "Replay the test run" }).click();
  await expect(page.getByText("recorded on a Base mainnet fork at block 62,300,000", { exact: true })).toBeVisible();
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  await expect(page.locator("#drill-steps")).toBeFocused();
  for (let i = 2; i <= 5; i++) {
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByText(`Step ${i} of 5`)).toBeVisible();
  }
  await expect(page.getByText("Health factor after", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Next step" })).toBeDisabled();
  await page.screenshot({ path: "../logs/judge-page.png", fullPage: true });
});

// Labels wrap only between words. A word of plain text must sit on one line; an address or hash may break anywhere. The page must not
// scroll sideways, and (tested by element edges, not only scroll width) no element may run past the right edge of the window.
for (const width of [390, 1440]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${width} px, ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme });

      test("no word is split, nothing runs off the right edge", async ({ page }) => {
        await page.goto("/judge");
        await expect(page.getByRole("heading", { name: "Verify it yourself" })).toBeVisible();
        await page.evaluate(() => document.fonts.ready);
        const result = await page.evaluate(() => {
          const split: string[] = [];
          const main = document.querySelector("main") as HTMLElement;
          const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT);
          for (let n = walker.nextNode(); n; n = walker.nextNode()) {
            const text = n.textContent ?? "";
            for (const m of text.matchAll(/[^\s-]+/g)) {
              if (m[0].length > 24) continue;
              const range = document.createRange();
              range.setStart(n, m.index ?? 0);
              range.setEnd(n, (m.index ?? 0) + m[0].length);
              const lines = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
              if (lines.size > 1) split.push(`"${m[0]}" on ${lines.size} lines`);
            }
          }
          const over: string[] = [];
          for (const el of Array.from(main.querySelectorAll<HTMLElement>("*"))) {
            const r = el.getBoundingClientRect();
            if (r.width > 0 && r.right > window.innerWidth + 0.5) over.push(`${el.tagName}.${el.className} right ${Math.round(r.right)}`);
          }
          const root = document.documentElement;
          return { split, over, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
        });
        expect(result.split, "words split across lines").toEqual([]);
        expect(result.over, "elements past the right edge").toEqual([]);
        expect(result.scrollWidth, "the page scrolls sideways").toBeLessThanOrEqual(result.clientWidth);
        await page.screenshot({ path: `../logs/judge-${width}-${colorScheme}.png`, fullPage: true });
      });

      test("keyboard: the replay button shows the focus ring and opens the steps", async ({ page }) => {
        await page.goto("/judge");
        const button = page.getByRole("button", { name: "Replay the test run" });
        await button.focus();
        await page.keyboard.press("Tab");
        await page.keyboard.press("Shift+Tab");
        await expect(button).toBeFocused();
        const outline = await button.evaluate((el) => getComputedStyle(el).outlineStyle + " " + getComputedStyle(el).outlineWidth);
        expect(outline).toBe("solid 3px");
        await page.keyboard.press("Enter");
        await expect(page.getByText("Step 1 of 5")).toBeVisible();
      });
    });
  }
}

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("the replay still works and nothing animates", async ({ page }) => {
    await page.goto("/judge");
    await page.getByRole("button", { name: "Replay the test run" }).click();
    await expect(page.getByText("Step 1 of 5")).toBeVisible();
    const running = await page.evaluate(() => document.getAnimations().length);
    expect(running).toBe(0);
  });
});
