import { expect, type Page } from "@playwright/test";
import { test } from "./capture";
import { chosenBefore, connectInHeader, installWallet, recordBeforeReady, setWallet, textsBeforeReady, wallet, walletAt } from "./wallet";

// The site's one wallet in the header: connect, the wallet list when several wallets announce themselves (EIP-6963), the chip menu
// (keyboard, focus, screen reader), and a disconnect that holds over a reload. The stub wallets answer on their own (chain 0x2105,
// Base): nothing here reads the fork.
const ALICE = "0x00000000000000000000000000000000000A11CE";
const BOB = "0x0000000000000000000000000000000000000B0B";
const BASE = "0x2105";
/** The chip's short address, whatever the case of its letters (the page shows the checksum form). */
const short = (a: string) => new RegExp(`^${a.slice(0, 6)}\\.\\.\\.${a.slice(-4)}$`, "i");

const banner = (page: Page) => page.getByRole("banner");
const connectButton = (page: Page) => banner(page).getByRole("button", { name: "Connect wallet" });
const ready = (page: Page) => expect(page.locator('[data-testid="header-wallet"][data-ready="true"]')).toBeAttached({ timeout: 30_000 });

test("one wallet: Connect wallet connects at once, and the chip opens Copy address and Disconnect by keyboard", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await installWallet(page, ALICE, { chain: BASE });
  await page.goto("/health");
  await ready(page);
  await connectButton(page).click();
  const chip = page.getByTestId("wallet-chip");
  await expect(chip).toHaveText(short(ALICE));
  await expect(chip).toHaveAttribute("aria-label", new RegExp(`^Connected wallet ${short(ALICE).source.slice(1)}`, "i"));
  await expect(chip).toHaveAttribute("aria-haspopup", "menu");

  // Keyboard: Enter opens the menu on its first item, the arrows move, Escape closes it and gives focus back to the chip.
  await chip.focus();
  await page.keyboard.press("Enter");
  await expect(chip).toHaveAttribute("aria-expanded", "true");
  await expect(page.getByRole("menuitem", { name: "Copy address" })).toBeFocused();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy address", "Change wallet", "Disconnect"]);
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Change wallet" })).toBeFocused();
  await page.keyboard.press("End");
  await expect(page.getByRole("menuitem", { name: "Disconnect" })).toBeFocused();
  await page.keyboard.press("ArrowDown");
  await expect(page.getByRole("menuitem", { name: "Copy address" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toHaveCount(0);
  await expect(chip).toBeFocused();

  // Copy address: the full address, said to a screen reader.
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("wallet-said")).toHaveText("Address copied.");
  expect((await page.evaluate(() => navigator.clipboard.readText())).toLowerCase()).toBe(ALICE.toLowerCase());
  await expect(chip).toBeFocused();

  // A click outside closes the menu.
  await chip.click();
  await page.locator("main").click({ position: { x: 5, y: 5 } });
  await expect(page.getByRole("menu")).toHaveCount(0);
});

test("disconnect holds after a reload: the page never reads the account until the user connects again", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);

  // A reload while connected: the wallet still shares the account, so the chip comes back with no prompt.
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE));
  expect((await wallet(page)).asked).not.toContain("eth_requestAccounts");

  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(connectButton(page)).toBeFocused();
  await expect(page.getByTestId("wallet-said")).toHaveText("Wallet disconnected.");
  expect((await wallet(page)).asked).toContain("wallet_revokePermissions");

  // A wallet with no revoke still shares the account: the stored disconnect alone keeps the page from asking for it.
  await page.evaluate(() => localStorage.setItem("__wallet:shared", "1"));
  await page.reload();
  await ready(page);
  await expect(connectButton(page)).toBeVisible();
  await expect(page.getByTestId("wallet-chip")).toHaveCount(0);
  expect((await wallet(page)).asked).not.toContain("eth_accounts");

  // Only the user connects again.
  await connectInHeader(page, ALICE);
});

test("two wallets: a short list by name and icon; the chosen one is the only one asked, and it is the one kept", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true, announce: { name: "Blue Wallet", rdns: "test.blue" } });
  await installWallet(page, BOB, { chain: BASE, remember: true, inject: false, key: "__wallet2", announce: { name: "Amber Wallet", rdns: "test.amber" } });
  await page.goto("/health");
  await ready(page);
  // Two wallets and no choice yet: the page asks neither of them for an account.
  expect((await wallet(page)).asked).toEqual([]);
  expect((await walletAt(page, "__wallet2")).asked).toEqual([]);

  await connectButton(page).click();
  await expect(connectButton(page)).toHaveAttribute("aria-expanded", "true");
  const list = page.getByTestId("wallet-list");
  await expect(list.getByRole("menuitem")).toHaveText(["Blue Wallet", "Amber Wallet"]);
  await expect(list.locator('img[src^="data:image/svg+xml"]')).toHaveCount(2);
  await expect(list.getByRole("menuitem", { name: "Blue Wallet" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(connectButton(page)).toBeFocused();

  await connectButton(page).click();
  await list.getByRole("menuitem", { name: "Amber Wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(BOB));
  expect((await wallet(page)).asked).toEqual([]);

  // After a reload the kept choice comes back through its own wallet only.
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(BOB));
  expect((await wallet(page)).asked).toEqual([]);
});

test("one connection for the site: a page reached from the nav has the same wallet, with no second prompt", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE });
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);
  await banner(page).getByRole("link", { name: "Borrow" }).click();
  // The borrow entry uses the same connection: it goes straight to that wallet's borrow page.
  await expect(page).toHaveURL(new RegExp(`/borrow/${ALICE}$`, "i"), { timeout: 30_000 });
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE));
  expect((await wallet(page)).asked.filter((m) => m === "eth_requestAccounts")).toHaveLength(1);
});

test("no wallet in the browser: the header says so in plain words", async ({ page }) => {
  await page.goto("/health");
  await ready(page);
  await connectButton(page).click();
  await expect(banner(page).getByRole("alert")).toHaveText("No wallet found in this browser. Install a wallet that works with Base, then reload.");
});

test("the 404 shows a connected wallet's chip, and no Connect wallet button", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/no-such-page");
  await ready(page);
  await expect(connectButton(page)).toHaveCount(0);
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);
  await page.goto("/no-such-page");
  await ready(page);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE));
  // Disconnect there: the chip goes and no button takes its place, so focus goes to the page's heading, never to nothing.
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(page.getByTestId("wallet-chip")).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("heading", { level: 1 })).toBeFocused();
});

const CAROL = "0x000000000000000000000000000000000000CA20";
const DAVE = "0x000000000000000000000000000000000000DA7E";

test("four wallets announce, and two extensions fight over window.ethereum: the page lists all four and uses the one chosen", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await installWallet(page, ALICE, { chain: BASE, remember: true, inject: false, key: "__w1", announce: { name: "HashPack", rdns: "app.hashpack" } });
  await installWallet(page, BOB, { chain: BASE, remember: true, inject: false, key: "__w2", announce: { name: "HOT Wallet", rdns: "org.hot-labs" } });
  await installWallet(page, CAROL, { chain: BASE, remember: true, inject: "lock", key: "__wallet", announce: { name: "MetaMask", rdns: "io.metamask" } });
  await installWallet(page, DAVE, { chain: BASE, remember: true, inject: "fight", key: "__w4", announce: { name: "Phantom", rdns: "app.phantom" } });
  await page.goto("/health");
  await ready(page);
  await connectButton(page).click();
  await expect(page.getByTestId("wallet-list").getByRole("menuitem")).toHaveText(["HashPack", "HOT Wallet", "MetaMask", "Phantom"]);
  await page.getByTestId("wallet-list").getByRole("menuitem", { name: "Phantom" }).click();
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(DAVE));
  // window.ethereum (MetaMask here) is never asked: the choice wins.
  expect((await wallet(page)).asked).toEqual([]);
  // The only page error is the extensions' own fight; the page itself never defines window.ethereum.
  expect(errors.filter((m) => !m.includes("Cannot redefine property: ethereum"))).toEqual([]);
  await page.reload();
  await ready(page);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(DAVE));
});

test("an account the wallet already allowed is never connected without the user: /borrow jumps only after the user connects", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.addInitScript(() => localStorage.setItem("__wallet:shared", "1"));
  await page.goto("/borrow");
  await ready(page);
  await expect(connectButton(page)).toBeVisible();
  await expect(page.getByTestId("wallet-chip")).toHaveCount(0);
  expect((await wallet(page)).asked).not.toContain("eth_accounts");
  await connectInHeader(page, ALICE);
  // Chosen here now: the page goes to that wallet's borrow page.
  await expect(page).toHaveURL(new RegExp(`/borrow/${ALICE}$`, "i"), { timeout: 30_000 });
});

test("one connection: with the wallet the header shows, /loan goes straight to that wallet's loan, also when it connects there", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);
  await page.goto("/loan");
  await expect(page).toHaveURL(new RegExp(`/loan/${ALICE}$`, "i"), { timeout: 30_000 });
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE));
  // A replace: Back does not return to /loan.
  await page.goBack();
  await expect(page).not.toHaveURL(/\/loan$/);

  // Connected on /loan itself: the same jump.
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await page.goto("/loan");
  await ready(page);
  await expect(page).toHaveURL(/\/loan$/);
  await page.getByRole("main").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page).toHaveURL(new RegExp(`/loan/${ALICE}$`, "i"), { timeout: 30_000 });
});

test("/loan with an account the wallet allowed before but the user never chose here: the connect step, no jump", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.addInitScript(() => localStorage.setItem("__wallet:shared", "1"));
  await page.goto("/loan");
  await ready(page);
  await expect(page.getByRole("heading", { name: "Connect your wallet to see your loan" })).toBeVisible();
  await expect(page).toHaveURL(/\/loan$/);
  expect((await wallet(page)).asked).not.toContain("eth_accounts");
});

test("wrong network at load: the header shows the chip and names the wrong network, and its menu switches to Base", async ({ page }) => {
  await installWallet(page, ALICE, { chain: "0x1" });
  await page.goto("/borrow");
  await ready(page);
  await connectInHeader(page, ALICE);
  // The borrow page follows the connected wallet to /borrow/<address>; the menu is opened after that move, not during it.
  await expect(page).toHaveURL(new RegExp(`/borrow/${ALICE}$`, "i"));
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE));
  await expect(banner(page).getByTestId("wrong-network-badge")).toHaveText("Wrong network");
  await page.getByTestId("wallet-chip").click();
  await expect(page.getByRole("menuitem")).toHaveText(["Copy address", "Change wallet", "Switch to Base", "Disconnect"]);
  await page.getByRole("menuitem", { name: "Switch to Base" }).click();
  await expect(banner(page).getByTestId("wrong-network-badge")).toHaveCount(0);
  expect((await wallet(page)).chain).toBe(BASE);
});

test("an account change in the wallet shows at once, and a locked wallet shows Connect wallet with no error", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);
  await setWallet(page, { account: BOB });
  await page.evaluate((b) => (window as unknown as { __wallet: { emit: (e: string, a: unknown) => void } }).__wallet.emit("accountsChanged", [b]), BOB);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(BOB));
  // Locked: the wallet shares no account.
  await setWallet(page, { accounts: false });
  await page.evaluate(() => (window as unknown as { __wallet: { emit: (e: string, a: unknown) => void } }).__wallet.emit("accountsChanged", []));
  await expect(connectButton(page)).toBeVisible();
  await expect(banner(page).getByRole("alert")).toHaveCount(0);
});

test("Change wallet: several wallets give the list; one wallet asks it for another account", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, announce: { name: "Blue Wallet", rdns: "test.blue" } });
  await page.goto("/health");
  await ready(page);
  await connectInHeader(page, ALICE);
  await setWallet(page, { pickNext: BOB });
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Change wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(BOB));
  expect((await wallet(page)).asked).toContain("wallet_requestPermissions");
});

test("a rejected connect says so in the header, and the button works again", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE });
  await page.goto("/health");
  await ready(page);
  await setWallet(page, { rejectNext: true });
  await connectButton(page).click();
  await expect(banner(page).getByRole("alert")).toHaveText("You cancelled the connection.");
  await connectInHeader(page, ALICE);
  await expect(banner(page).getByRole("alert")).toHaveCount(0);
});

test("a kept choice whose wallet is gone shows Connect wallet, not an error", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE });
  await page.addInitScript(() => localStorage.setItem("tutela:wallet", JSON.stringify({ rdns: "test.gone" })));
  await page.goto("/health");
  await ready(page);
  await expect(connectButton(page)).toBeVisible();
  await expect(banner(page).getByRole("alert")).toHaveCount(0);
  expect((await wallet(page)).asked).toEqual([]);
});

for (const width of [390, 1440]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`${width} px ${colorScheme}: the header keeps two rows, and the open menu stays on the screen`, async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
      await page.emulateMedia({ colorScheme });
      await installWallet(page, ALICE, { chain: BASE });
      await page.goto("/health");
      await ready(page);
      const rows = async () => {
        const logo = await page.locator(".t-logo").boundingBox();
        const right = await page.locator(".t-head-right").boundingBox();
        const nav = await page.locator(".t-nav").boundingBox();
        return { logo, right, nav };
      };
      // Not connected: Connect wallet, the Base mark and the theme button share the logo's row.
      let r = await rows();
      expect(Math.abs(r.right!.y - r.logo!.y)).toBeLessThan(r.logo!.height);
      expect(r.nav!.y).toBeGreaterThanOrEqual(r.right!.y + r.right!.height - 1);
      await connectInHeader(page, ALICE);
      r = await rows();
      expect(Math.abs(r.right!.y - r.logo!.y)).toBeLessThan(r.logo!.height);
      await page.getByTestId("wallet-chip").click();
      const menu = await page.getByRole("menu").boundingBox();
      expect(menu!.x).toBeGreaterThanOrEqual(0);
      expect(menu!.x + menu!.width).toBeLessThanOrEqual(width);
      await page.screenshot({ path: `../logs/header-wallet-${width}-${colorScheme}.png` });
    });
  }
}

test("the top row: Base, the theme button, then the wallet at the far right", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE });
  await page.goto("/health");
  await ready(page);
  const banner = page.getByRole("banner");
  const base = await banner.locator(".t-base").boundingBox();
  const theme = await banner.getByTestId("theme-button").boundingBox();
  const connect = await connectButton(page).boundingBox();
  expect(base && theme && connect).toBeTruthy();
  expect(base!.x).toBeLessThan(theme!.x);
  expect(theme!.x).toBeLessThan(connect!.x);
  await connectInHeader(page, ALICE);
  const chip = await page.getByTestId("wallet-chip").boundingBox();
  expect(theme!.x).toBeLessThan(chip!.x);
});

test("the theme button: one 44 px button that names its action and switches the theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" });
  await page.goto("/health");
  const button = page.getByRole("banner").getByTestId("theme-button");
  await expect(page.getByRole("banner").getByRole("button", { name: "Light" })).toHaveCount(0);
  await expect(button).toHaveAccessibleName("Switch to dark mode");
  const box = await button.boundingBox();
  expect(box && [Math.round(box.width), Math.round(box.height)]).toEqual([44, 44]);
  await button.click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await expect(button).toHaveAccessibleName("Switch to light mode");
  const after = await button.boundingBox();
  expect(after && [Math.round(after.x), Math.round(after.width)]).toEqual([Math.round(box!.x), 44]);
  await page.reload();
  await expect(page.getByRole("banner").getByTestId("theme-button")).toHaveAccessibleName("Switch to light mode");
});

for (const path of ["/health", "/loan", "/borrow"]) {
  test(`no flicker on ${path}: with a wallet chosen before, nothing for no wallet shows while the wallet is checked`, async ({ page }) => {
    await chosenBefore(page);
    await installWallet(page, ALICE, { chain: BASE, remember: true, slowAccounts: 1_500 });
    await recordBeforeReady(page);
    await page.goto(path);
    await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE), { timeout: 15_000 });
    const before = await textsBeforeReady(page);
    expect(before.length).toBeGreaterThan(0);
    for (const t of before) {
      expect(t).not.toContain("Connect wallet");
      expect(t).not.toContain("Connect your wallet to see your loan");
      expect(t).not.toContain("Borrow USDC against your stock");
    }
    if (path !== "/health") expect(before.some((t) => t.includes("Checking your wallet"))).toBe(true);
    if (path !== "/health") await expect(page).toHaveURL(new RegExp(`${path}/${ALICE}$`, "i"));
  });
}

/** Every text of the page while it is still on `path` (before the jump to the wallet's page leaves it). */
async function recordOn(page: Page, path: string) {
  await page.addInitScript((p) => {
    const seen: string[] = [];
    (window as unknown as { __onEntry: string[] }).__onEntry = seen;
    const look = () => {
      if (location.pathname === p && document.body) seen.push(document.body.innerText);
    };
    new MutationObserver(look).observe(document, { subtree: true, childList: true, characterData: true, attributes: true });
  }, path);
}
const recordOnLoan = (page: Page) => recordOn(page, "/loan");
/** Holds the page's own request for the wallet's page under `base` (the jump) for `ms`, then lets it through. */
async function slowLoanPage(page: Page, ms: number, base = "/loan") {
  await page.route(
    (url) => url.pathname.toLowerCase() === `${base}/${ALICE.toLowerCase()}`,
    async (route) => {
      await new Promise((r) => setTimeout(r, ms));
      await route.continue().catch(() => {});
    },
  );
}

test("/loan with a wallet connected here and a slow loan page: Opening your loan, never the connect step", async ({ page }) => {
  await chosenBefore(page);
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await recordOnLoan(page);
  await slowLoanPage(page, 2_000);
  await page.goto("/loan");
  await expect(page.getByTestId("loan-opening")).toContainText("Opening your loan", { timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/loan/${ALICE}$`, "i"), { timeout: 30_000 });
  const seen = await page.evaluate(() => (window as unknown as { __onEntry: string[] }).__onEntry);
  expect(seen.length).toBeGreaterThan(0);
  for (const t of seen) {
    expect(t).not.toContain("Connect your wallet to see your loan");
    expect(t).not.toContain("Check a loan without a wallet");
  }
});

test("/loan with a jump that does not arrive: after 8 s a plain link to the wallet's loan", async ({ page }) => {
  await chosenBefore(page);
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await slowLoanPage(page, 20_000);
  await page.goto("/loan");
  const opening = page.getByTestId("loan-opening");
  await expect(opening).toContainText("Opening your loan", { timeout: 15_000 });
  await expect(opening.getByRole("link", { name: "Open your loan" })).toHaveCount(0);
  await expect(opening.getByRole("link", { name: "Open your loan" })).toHaveAttribute("href", new RegExp(`^/loan/${ALICE}$`, "i"), { timeout: 12_000 });
  await expect(page.getByText("Connect your wallet to see your loan")).toHaveCount(0);
});

test("/borrow with a wallet connected here and a slow borrow page: Opening the borrow page, never the intro plate", async ({ page }) => {
  await chosenBefore(page);
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await recordOn(page, "/borrow");
  await slowLoanPage(page, 2_000, "/borrow");
  await page.goto("/borrow");
  await expect(page.getByTestId("borrow-opening")).toContainText("Opening the borrow page", { timeout: 15_000 });
  await expect(page).toHaveURL(new RegExp(`/borrow/${ALICE}$`, "i"), { timeout: 30_000 });
  const seen = await page.evaluate(() => (window as unknown as { __onEntry: string[] }).__onEntry);
  expect(seen.length).toBeGreaterThan(0);
  for (const t of seen) {
    expect(t).not.toContain("Borrow USDC against your stock");
    expect(t).not.toContain("Check a loan without a wallet");
  }
});

test("/borrow with a jump that does not arrive: after 8 s a plain link to the wallet's borrow page", async ({ page }) => {
  await chosenBefore(page);
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await slowLoanPage(page, 20_000, "/borrow");
  await page.goto("/borrow");
  const opening = page.getByTestId("borrow-opening");
  await expect(opening).toContainText("Opening the borrow page", { timeout: 15_000 });
  await expect(opening.getByRole("link", { name: "Open the borrow page" })).toHaveAttribute("href", new RegExp(`^/borrow/${ALICE}$`, "i"), { timeout: 12_000 });
});

const switchTo = async (page: Page, account: string) => {
  await setWallet(page, { account });
  await page.evaluate((b) => (window as unknown as { __wallet: { emit: (e: string, a: unknown) => void } }).__wallet.emit("accountsChanged", [b]), account);
};

test("/borrow/<A>: a header wallet change moves to /borrow/<B>, and Disconnect goes back to /borrow", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/borrow");
  await ready(page);
  await connectInHeader(page, ALICE);
  await expect(page).toHaveURL(new RegExp(`/borrow/${ALICE}$`, "i"), { timeout: 30_000 });
  await switchTo(page, BOB);
  await expect(page).toHaveURL(new RegExp(`/borrow/${BOB}$`, "i"), { timeout: 30_000 });
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(page).toHaveURL(/\/borrow$/, { timeout: 30_000 });
});

test("/loan/<A>: a header wallet change moves only when A was the connected wallet", async ({ page }) => {
  await installWallet(page, ALICE, { chain: BASE, remember: true });
  await page.goto("/loan");
  await ready(page);
  await connectInHeader(page, ALICE);
  await expect(page).toHaveURL(new RegExp(`/loan/${ALICE}$`, "i"), { timeout: 30_000 });
  await switchTo(page, BOB);
  await expect(page).toHaveURL(new RegExp(`/loan/${BOB}$`, "i"), { timeout: 30_000 });
  // Another wallet's loan, opened by its link: a wallet change leaves it, and so does Disconnect.
  const other = "0x000000000000000000000000000000000000dEaD";
  await page.goto(`/loan/${other}`);
  // A full page load starts the stub wallet again with its first account.
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(ALICE), { timeout: 15_000 });
  await switchTo(page, BOB);
  await expect(page.getByTestId("wallet-chip")).toHaveText(short(BOB));
  await page.waitForTimeout(1_000);
  await expect(page).toHaveURL(new RegExp(`/loan/${other}$`, "i"));
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(connectButton(page)).toBeVisible();
  await expect(page).toHaveURL(new RegExp(`/loan/${other}$`, "i"));
});

test("/loan/<wallet>: the heading shows the short address with a copy button, never the full 42 characters", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/loan/${ALICE}`);
  const h1 = page.getByRole("main").getByRole("heading", { level: 1 });
  await expect(h1).toHaveText(new RegExp(`^Loan ${ALICE.slice(0, 6)}\\.\\.\\.${ALICE.slice(-4)}$`, "i"));
  await page.getByRole("main").getByRole("button", { name: "Copy the address" }).click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).toLowerCase()).toBe(ALICE.toLowerCase());
});

test("the header keeps the button's width while the wallet is checked", async ({ page }) => {
  await chosenBefore(page);
  await installWallet(page, ALICE, { chain: BASE, remember: true, slowAccounts: 3_000 });
  await page.goto("/health");
  const wait = page.getByTestId("wallet-wait");
  await expect(wait).toBeVisible();
  const w = await wait.boundingBox();
  await page.getByTestId("wallet-chip").waitFor({ timeout: 15_000 });
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  const c = await connectButton(page).boundingBox();
  expect(Math.round(w!.width)).toBe(Math.round(c!.width));
});

test("/borrow/<wallet>: the heading shows the short address with a copy button, never the full 42 characters", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.goto(`/borrow/${ALICE}`);
  const h1 = page.getByRole("heading", { level: 1 });
  await expect(h1).toContainText(short(ALICE).source.replace(/^\^|\$$/g, "").replace(/\\\./g, "."), { ignoreCase: true });
  await expect(h1).not.toContainText(ALICE.slice(2), { ignoreCase: true });
  await page.getByRole("main").getByRole("button", { name: "Copy the address" }).click();
  expect((await page.evaluate(() => navigator.clipboard.readText())).toLowerCase()).toBe(ALICE.toLowerCase());
  await expect(page.getByRole("main").getByRole("status").filter({ hasText: "Address copied." })).toHaveCount(1);
});

// Shots of the header for review: not connected and connected, at a phone, a large phone and a desktop width, light and dark.
for (const width of [320, 390, 1440]) {
  for (const colorScheme of ["light", "dark"] as const) {
    test(`header shots at ${width} px, ${colorScheme}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 700 });
      await page.emulateMedia({ colorScheme });
      await installWallet(page, ALICE, { chain: BASE });
      await page.goto("/health");
      await ready(page);
      await page.getByRole("banner").screenshot({ path: `../logs/header-${width}-${colorScheme}-off.png` });
      await connectInHeader(page, ALICE);
      await page.getByRole("banner").screenshot({ path: `../logs/header-${width}-${colorScheme}-on.png` });
      const w = await page.evaluate(() => document.documentElement.scrollWidth);
      expect(w).toBeLessThanOrEqual(width);
    });
  }
}
