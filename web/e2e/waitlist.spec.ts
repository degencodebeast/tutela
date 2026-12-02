import { expect, test } from "@playwright/test";
import fork from "../../config/tutela.json";

// The waitlist section on the start page and the health page. The committed config has an empty link, so there the
// section must be absent. A verify run on a scratch copy sets a test link of the allowed form; then the section, its
// link attributes and both colour schemes are checked, and no request goes to tally.so during a page load.
const link: string = fork.waitlistUrl;
const stagedBorrower = process.env.STAGED_BORROWER ?? "";

test("start page: no section when the link is empty; with a link, a plain new-tab link and no Tally request", async ({ page }) => {
  const tallyRequests: string[] = [];
  page.on("request", (r) => {
    if (new URL(r.url()).hostname.endsWith("tally.so")) tallyRequests.push(r.url());
  });
  await page.goto("/");
  const section = page.getByRole("region", { name: "Join the waitlist" });
  if (link === "") {
    await expect(section).toHaveCount(0);
    await expect(page.getByText("Join the waitlist")).toHaveCount(0);
    return;
  }
  const button = section.getByRole("link", { name: "Join the waitlist" });
  await expect(button).toHaveAttribute("href", link);
  await expect(button).toHaveAttribute("target", "_blank");
  await expect(button).toHaveAttribute("rel", "noopener noreferrer");
  await expect(section).toContainText("The form opens on Tally, which stores your answers.");
  await expect(page.locator("iframe, script[src*='tally']")).toHaveCount(0);
  expect(tallyRequests).toEqual([]);

  // The start page has no dark theme: the wrapper that carries the tokens must not paint a dark block behind the section.
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    const wrapper = await page.locator(".t-inline").evaluate((el) => getComputedStyle(el).backgroundColor);
    expect(wrapper, `wrapper background in ${scheme}`).toBe("rgba(0, 0, 0, 0)");
  }
  await section.scrollIntoViewIfNeeded();
  await page.screenshot({ path: "../logs/waitlist-start-dark.png", fullPage: true });
});

test("health page: the section sits below the result, in light and dark", async ({ page }) => {
  expect(stagedBorrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await page.goto(`/health/${stagedBorrower}`);
  const section = page.getByRole("region", { name: "Join the waitlist" });
  if (link === "") {
    await expect(section).toHaveCount(0);
    return;
  }
  await expect(section).toBeVisible();
  const margin = await page.getByTestId("margin-line").boundingBox();
  const box = await section.boundingBox();
  expect(box && margin && box.y > margin.y + margin.height, "the section is below the result").toBe(true);
  for (const scheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await expect(section.getByRole("link", { name: "Join the waitlist" })).toBeVisible();
    await section.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `../logs/waitlist-${scheme}.png`, fullPage: true });
  }
});
