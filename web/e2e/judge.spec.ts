import { expect } from "@playwright/test";
import { test } from "./capture";
import mainnet from "../../config/deployments/mainnet.json";
import { REAL_CASE } from "../lib/realCase";
import { loanTestProofView } from "../lib/loanTestProof";

// The Verify page on the built app. It needs no wallet and no loan. The commands and hashes now live in docs/technical-checks.md.
test("the Verify page is short and plain, links resolve, and the test run replays to its receipt", async ({ page }) => {
  await page.goto("/judge");
  await expect(page.getByRole("heading", { level: 1, name: "Check it yourself" })).toBeVisible();
  await expect(page.getByText("It takes about two minutes. Start with the real rescue.")).toBeVisible();
  const order = ["A real rescue on Base", "The same loan, with and without Tutela", "Watch a test run", "What a real liquidation cost", "What we can and can’t change", "Known limits"];
  for (const h of order) await expect(page.getByRole("heading", { level: 2, name: h, exact: true })).toBeVisible();
  // The real rescue comes first: the level 2 headings are in this order and no other.
  expect(await page.locator("main h2").allTextContents()).toEqual(order);
  await expect(page.locator("main li.tv-step")).toHaveCount(4);
  await expect(page.locator("main table")).toHaveCount(0);

  // The two cases come from one recorded run.
  await expect(page.getByText("0.93", { exact: true })).toBeVisible();
  await expect(page.getByText("Liquidated", { exact: true })).toBeVisible();
  await expect(page.getByText("1.06", { exact: true })).toBeVisible();
  await expect(page.getByText("Still open", { exact: true })).toBeVisible();
  await expect(page.getByText("Replay on a copy of Base", { exact: true })).toHaveCount(2);

  // Basescan links: the deployed guard's source, the real case's liquidation and each linked step of the loan test proof, and no other. The GitHub block is hidden while the repository is private.
  const hrefs = await page.locator("main a[href]").evaluateAll((els) => els.map((e) => e.getAttribute("href") ?? ""));
  const proofLinks = loanTestProofView().rows.flatMap((row) => (row.link ? [row.link.href] : []));
  expect(proofLinks.length).toBeGreaterThan(0);
  const allowed = [`https://basescan.org/address/${mainnet.guard}#code`, REAL_CASE.txUrl, ...proofLinks];
  expect(hrefs.filter((h) => h.includes("basescan.org") && !allowed.includes(h))).toEqual([]);
  for (const h of allowed) expect(hrefs, h).toContain(h);
  await expect(page.getByText("See it on Basescan", { exact: true })).toHaveCount(proofLinks.length);
  for (const row of loanTestProofView().rows) {
    if (row.link) await expect(page.getByRole("link", { name: `${row.step}: see it on Basescan`, exact: true })).toHaveAttribute("href", row.link.href);
  }
  await expect(page.getByText("Protect on Base: none recorded yet.")).toHaveCount(0);
  await expect(page.getByText("Technical checks")).toHaveCount(0);
  for (const href of hrefs.filter((h) => h.startsWith("/"))) {
    const res = await page.request.get(href);
    expect(res.status(), href).toBe(200);
  }
  for (const href of hrefs) expect(href, "no placeholder link").toMatch(/^(\/|https:\/\/)\S+$/);

  // Replay the test run, one step at a time, to the receipt. The button is a real control: it opens the steps.
  await expect(page.getByText("Step 1 of 5")).toHaveCount(0);
  await page.getByRole("button", { name: "Replay the test run" }).click();
  // It plays on its own; the check pauses it, then steps by hand.
  await page.getByRole("button", { name: "Pause" }).click();
  await expect(page.getByText("Recorded on a copy of Base. No real money.", { exact: true })).toBeVisible();
  await expect(page.getByText("Step 1 of 5")).toBeVisible();
  for (let i = 2; i <= 5; i++) {
    await page.getByRole("button", { name: "Next step" }).click();
    await expect(page.getByText(`Step ${i} of 5`)).toBeVisible();
  }
  await expect(page.getByText("Health factor after", { exact: true }).first()).toBeVisible();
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
        await expect(page.getByRole("heading", { name: "Check it yourself" })).toBeVisible();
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

// The replay OPEN at every step must fit too: the step note holds a long unbroken hash, which once widened the page at a phone width.
// Measured by element edges and by page width at each step, from a phone to a wide window.
for (const width of [320, 390, 720, 768, 1024, 1440]) {
  test.describe(`replay open, ${width} px`, () => {
    test.use({ viewport: { width, height: 900 } });

    const fits = async (page: import("@playwright/test").Page, label: string) => {
      const r = await page.evaluate(() => {
        const main = document.querySelector("main") as HTMLElement;
        const over: string[] = [];
        for (const el of Array.from(main.querySelectorAll<HTMLElement>("*"))) {
          const b = el.getBoundingClientRect();
          if (b.width > 0 && b.right > window.innerWidth + 0.5) over.push(`${el.tagName}.${el.className} right ${Math.round(b.right)}`);
          // Text that runs out of its own box (a line that cannot wrap) also widens the page, though the box itself fits.
          if (el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== "inline") over.push(`${el.tagName}.${el.className} text ${el.scrollWidth} in ${el.clientWidth}`);
        }
        const root = document.documentElement;
        return { over, scrollWidth: root.scrollWidth, clientWidth: root.clientWidth };
      });
      expect(r.over, `${label}: elements past the right edge`).toEqual([]);
      expect(r.scrollWidth, `${label}: the page scrolls sideways`).toBeLessThanOrEqual(r.clientWidth);
    };

    test("every step fits, from step 1 to the receipt", async ({ page }) => {
      await page.goto("/judge");
      await page.getByRole("button", { name: "Replay the test run" }).click();
      await page.getByRole("button", { name: "Pause" }).click();
      for (let i = 1; i <= 5; i++) {
        await expect(page.getByText(`Step ${i} of 5`)).toBeVisible();
        await fits(page, `step ${i}`);
        if (i < 5) await page.getByRole("button", { name: "Next step" }).click();
      }
      await page.screenshot({ path: `../logs/judge-open-${width}.png`, fullPage: true });
    });

    test("the receipt link from the start page opens the replay at step 5, and it fits", async ({ page }) => {
      await page.goto("/judge?drill=receipt#drill");
      await expect(page.getByText("Step 5 of 5")).toBeVisible();
      await expect(page.getByText("Health factor after", { exact: true }).first()).toBeVisible();
      await expect(page.getByRole("button", { name: "Start again" })).toBeEnabled();
      await fits(page, "receipt link");
    });
  });
}

test.describe("reduced motion", () => {
  test.use({ reducedMotion: "reduce" });
  test("the replay still works and nothing animates", async ({ page }) => {
    await page.goto("/judge");
    await page.getByRole("button", { name: "Replay the test run" }).click();
    // Reduced motion: the final state at once, and nothing plays.
    await expect(page.getByText("Step 5 of 5")).toBeVisible();
    const running = await page.evaluate(() => document.getAnimations().length);
    expect(running).toBe(0);
  });
});
