import { expect } from "@playwright/test";
import { test } from "./capture";

// The start page: nothing runs past the edge of a phone screen (checked by element edges, not by scroll width), the
// On and Off pictures are not controls, the theme buttons work, and reduced motion stops the animation.
test("390 px: no visible element runs past the right edge", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  const bad = await page.evaluate(() =>
    [...document.querySelectorAll(".tl-root *")]
      .filter((e) => {
        const r = e.getBoundingClientRect();
        const s = getComputedStyle(e);
        return r.width > 0 && s.display !== "none" && s.position !== "absolute" && (r.right > 390.5 || r.left < -0.5);
      })
      .map((e) => String(e.className)),
  );
  expect(bad).toEqual([]);
  await page.screenshot({ path: "../logs/start-390.png", fullPage: true });
});

test("the On and Off pictures are hidden from assistive technology and take no clicks", async ({ page }) => {
  await page.goto("/");
  const pics = page.locator(".tl-switch");
  await expect(pics).toHaveCount(2);
  for (const pic of await pics.all()) {
    await expect(pic).toHaveAttribute("aria-hidden", "true");
    await expect(pic).toHaveCSS("pointer-events", "none");
  }
  await expect(page.getByRole("button", { name: /^(On|Off)$/ })).toHaveCount(0);
  await expect(page.getByText("sample data").first()).toBeVisible();
  await expect(page.getByText("illustration").first()).toBeVisible();
});

test("the Dark button sets the theme and the choice is kept after a reload", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Dark" }).first().click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
});

test("reduced motion: no animation runs", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  for (const sel of [".tl-n2", ".tl-line", ".tl-key", ".tl-dot", ".tl-stepped"]) {
    await expect(page.locator(sel).first()).toHaveCSS("animation-name", "none");
  }
});
