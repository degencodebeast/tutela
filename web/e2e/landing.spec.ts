import { expect } from "@playwright/test";
import { test } from "./capture";

// The start page: nothing runs past the edge of a phone screen (checked by element edges, not by scroll width), the
// On and Off pictures are not controls, the theme buttons work, and reduced motion stops the animation.
// Every width from a small phone to a wide desktop, in both color schemes: no visible element runs past the viewport or past its
// plate, well, cell or form, and nothing is clipped. Element edges, not scroll width.
for (const width of [320, 390, 600, 720, 768, 900, 1024, 1440]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`${width} px, ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 900 }, colorScheme, reducedMotion: "reduce" });

      test("no element runs past the screen, its plate or its cell", async ({ page }) => {
        await page.goto("/");
        const bad = await page.evaluate((w) => {
          const out: string[] = [];
          for (const e of Array.from(document.querySelectorAll(".tl-root *"))) {
            const s = getComputedStyle(e);
            const r = e.getBoundingClientRect();
            if (r.width === 0 || s.display === "none" || (e.closest("svg") && e.tagName !== "svg")) continue;
            if (r.right > w + 0.5 || r.left < -0.5) out.push(`viewport ${e.className} right ${Math.round(r.right)}`);
            const host = e.parentElement?.closest(".tl-plate,.tl-well,.tl-receipt,.tl-ba>div,.tl-field,.tl-fields>div,.tl-last,.tl-form");
            if (host && e !== host) {
              const h = host.getBoundingClientRect();
              if (r.right > h.right + 0.5 || r.left < h.left - 0.5) out.push(`outside ${e.className} in ${String(host.className).split(" ")[0]}`);
            }
            if (e.matches("span,div,dd,dt,strong,h1,h2,h3,p,a,button,label") && s.display !== "inline" && e.clientWidth > 0 && e.scrollWidth > e.clientWidth + 1) out.push(`clipped ${e.className}`);
          }
          return Array.from(new Set(out)).slice(0, 12);
        }, width);
        expect(bad).toEqual([]);
        await page.screenshot({ path: `../logs/start-${width}-${colorScheme}.png`, fullPage: true });
      });
    });
  }
}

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
