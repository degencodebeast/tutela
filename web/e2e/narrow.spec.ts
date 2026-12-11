import { expect, type Page } from "@playwright/test";
import { test } from "./capture";

// No sideways scroll at 390 x 844, in light and dark, on the loan page, the borrow screen and the guard setup (with the
// wallet connected: the wallet line was the widest). The document width equals the window width: scrollWidth <= clientWidth, and
// the window is 390 wide. wallet.ts needs the fork address at load time and the region step loads every read spec without it,
// so it is imported inside the tests. Read-only: the specs that send transactions run after this one.
const guardLoan = process.env.STAGED_GUARD_BORROWER ?? "";
const protectedLoan = process.env.STAGED_PROTECTED ?? "";
const borrowAccount = process.env.STAGED_BORROW_ACCOUNT ?? "";
const ADDRESS = /^0x[0-9a-fA-F]{40}$/;
// Without the staged addresses the URLs fall back to /loan and /borrow and the test wallet has no account, so a run
// outside scripts/page-path.sh fails here with the reason, not later on a missing health factor.
const staged = (name: string, value: string) => expect(value, `${name} is not set: run this spec through scripts/page-path.sh`).toMatch(ADDRESS);

async function widths(page: Page): Promise<{ scrollWidth: number; clientWidth: number; widest: string }> {
  return page.evaluate(() => {
    const root = document.documentElement;
    // The widest element past the window, named by tag, test id and class, so a failure says where to look.
    let widest = "";
    let over = 0;
    for (const el of Array.from(document.body.querySelectorAll("*"))) {
      const right = el.getBoundingClientRect().right;
      if (right - root.clientWidth > over) {
        over = right - root.clientWidth;
        widest = `${el.tagName.toLowerCase()}[${el.getAttribute("data-testid") ?? ""}].${String(el.getAttribute("class") ?? "")} +${Math.round(over)}px`;
      }
    }
    return { scrollWidth: root.scrollWidth, clientWidth: root.clientWidth, widest };
  });
}

async function expectNoSidewaysScroll(page: Page) {
  const w = await widths(page);
  expect(w.clientWidth, "the window is 390 wide").toBe(390);
  expect(w.scrollWidth, `document wider than the window; widest: ${w.widest}`).toBeLessThanOrEqual(w.clientWidth);
}

for (const colorScheme of ["light", "dark"] as const) {
  test.describe(`390 px, ${colorScheme}`, () => {
    test.use({ viewport: { width: 390, height: 844 }, colorScheme });

    test("the guard setup, before and after the wallet connects", async ({ page }) => {
      staged("STAGED_GUARD_BORROWER", guardLoan);
      const { installWallet } = await import("./wallet");
      await installWallet(page, guardLoan);
      await page.goto(`/loan/${guardLoan}`);
      await expect(page.getByTestId("health-factor")).toBeVisible();
      await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
      await expect(page.getByRole("heading", { name: "Set up the guard" })).toBeVisible();
      // Measure the page with the estimate sentence loaded, not "Updating the estimate.".
      await expect(page.getByTestId("setup-estimate")).toContainText("Estimate: if your health factor drops to", { timeout: 30_000 });
      await expectNoSidewaysScroll(page);
      await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
      await expect(page.getByTestId("wallet-chip")).toContainText(guardLoan.slice(0, 6));
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `../logs/narrow-setup-${colorScheme}.png`, fullPage: true });
    });

    test("the loan page with a receipt", async ({ page }) => {
      staged("STAGED_PROTECTED", protectedLoan);
      await page.goto(`/loan/${protectedLoan}`);
      await expect(page.getByTestId("receipt").first()).toBeVisible();
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `../logs/narrow-loan-${colorScheme}.png`, fullPage: true });
    });

    test("the borrow screen, before and after the wallet connects", async ({ page }) => {
      staged("STAGED_BORROW_ACCOUNT", borrowAccount);
      const { installWallet } = await import("./wallet");
      await installWallet(page, borrowAccount);
      await page.goto(`/borrow/${borrowAccount}`);
      await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
      await expectNoSidewaysScroll(page);
      await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
      await expect(page.getByTestId("wallet-chip")).toContainText(borrowAccount.slice(0, 6));
      await expectNoSidewaysScroll(page);
      await page.screenshot({ path: `../logs/narrow-borrow-${colorScheme}.png`, fullPage: true });
    });
  });
}

// The header with a wallet, at the narrow widths: the chip, and the chip with the wrong-network mark. Stub wallets, no fork.
for (const width of [320, 360, 390]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test.describe(`header wallet at ${width} px, ${colorScheme}`, () => {
      test.use({ viewport: { width, height: 844 }, colorScheme });
      for (const [state, chain] of [
        ["connected", "0x2105"],
        ["wrong network", "0xa"],
      ] as const) {
        test(`${state}: no sideways scroll, and the theme switch stays in the window`, async ({ page }) => {
          const { installWallet, connectInHeader } = await import("./wallet");
          const account = "0x000000000000000000000000000000000000A320";
          await installWallet(page, account, { chain });
          await page.goto("/health");
          await expect(page.getByTestId("header-wallet")).toHaveAttribute("data-ready", "true");
          await connectInHeader(page, account);
          if (state === "wrong network") await expect(page.getByTestId("wrong-network-badge")).toContainText("Wrong network");
          const w = await widths(page);
          expect(w.clientWidth).toBe(width);
          expect(w.scrollWidth, `document wider than the window; widest: ${w.widest}`).toBeLessThanOrEqual(w.clientWidth);
          const themes = await page.getByRole("banner").getByTestId("theme-button").boundingBox();
          expect(themes && themes.x + themes.width).toBeLessThanOrEqual(width);
          await page.screenshot({ path: `../logs/narrow-header-${state.replace(" ", "-")}-${width}-${colorScheme}.png` });
        });
      }
    });
  }
}

// The four page links fit their row at every narrow width: nothing scrolls or is cut off.
for (const width of [320, 360, 390]) {
  test(`the page nav fits at ${width} px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 700 });
    await page.goto("/health");
    const m = await page.getByRole("navigation", { name: "Pages" }).evaluate((nav) => {
      const links = Array.from(nav.querySelectorAll("a")).map((a) => Math.round(a.getBoundingClientRect().right));
      return { scroll: nav.scrollWidth, client: nav.clientWidth, lastRight: Math.max(...links), width: window.innerWidth };
    });
    expect(m.scroll, JSON.stringify(m)).toBeLessThanOrEqual(m.client);
    expect(m.lastRight, JSON.stringify(m)).toBeLessThanOrEqual(m.width);
  });
}
