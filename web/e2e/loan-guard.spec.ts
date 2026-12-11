import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "./capture";
import { createPublicClient, createWalletClient, encodeFunctionData, http, parseAbi, type Address, type Hex } from "viem";
import { builderCodeSuffix } from "../lib/builderCode";
import { installWallet, RPC, rpc, setWallet, wallet, type WalletState } from "./wallet";

// Ticket 17 on the local copy of Base: the loan page controls, driven the way a user does, with a wallet that
// signs on Anvil. scripts/page-path.sh stages a second loan (Anvil dev account 3) in STAGED_GUARD_BORROWER,
// so these tests never change the loan the walking path reads. The tests run in order and build on each other.
// The fork of this ticket: page-path.sh exports its address from FORK_PORT.
const borrower = (process.env.STAGED_GUARD_BORROWER ?? "") as Address;
const CONSENT =
  "I confirm I am not a US person, am eligible under my local law, and understand the guard sells part of my stock to repay my loan.";
// The suffix every write must end with, built from the Builder Code in the shared config the page reads, not a constant here.
const SUFFIX = builderCodeSuffix((JSON.parse(readFileSync(path.join(process.cwd(), "..", "config", "tutela.json"), "utf8")) as { builderCode: { value: string } }).builderCode.value);

const spoke = "0x17905Db0e4A3514467539956c084180616AE7B8D" as const;
const giver = "0x9E81c2fDE4E34CAB3AB1667ca3c932dBAED95F08" as const;
const taker = "0x8481204E528735aF2F3391AD98f36E757A56D695" as const;
const hub = "0xa4d5947Eb727A052bae69C593FfC84247EC9864E" as const;

const rpcClient = createPublicClient({ transport: http(RPC) });

/** Moves a range input the way a keyboard or a drag does: sets the value, then fires the input event. */
async function setRange(page: Page, selector: string, value: number) {
  await page.locator(selector).evaluate((el, v) => {
    const input = el as HTMLInputElement;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, String(v));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }, value);
}

const written: string[] = [];
async function keepHashes(page: Page) {
  written.push(...(await wallet(page)).hashes);
}

async function openLoan(page: Page) {
  await installWallet(page, borrower);
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  page.on("console", (m) => (m.type() === "error" ? console.log(`console error: ${m.text().slice(0, 300)}`) : undefined));
  await page.goto(`/loan/${borrower}`);
  await expect(page.getByTestId("health-factor")).toBeVisible();
  // The first hydration of a page can take a while on a cold browser, so this wait is long.
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
}

async function connectWallet(page: Page) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toContainText(borrower.slice(0, 6));
}

/** Setup from the form to "Guard on", with the three steps a user clicks. */
async function runSetup(page: Page, allowance: string | null) {
  if (allowance !== null) await page.locator("#allowance").fill(allowance);
  await page.getByLabel(CONSENT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("flow-text")).toContainText("Two Aave contracts need your permission");
  await expect(page.getByTestId("flow-note")).toContainText("there is no network fee");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toContainText("This lets the guard use up to");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract.");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  // The line says what the state is: on, on and waiting, or the transaction went through but the guard cannot act yet.
  await expect(page.getByTestId("guard-message")).toHaveText(
    /^(The guard is on\.|The guard is on, but it's waiting\. The status message says why\.|Your transaction went through, but the guard can't step in yet\. The status message says why\.)$/,
    { timeout: 20_000 },
  );
}

/** Waits for a mined receipt and checks it succeeded. */
async function succeeded(hash: Hex) {
  await expect
    .poll(async () => (await rpc<{ status: string } | null>("eth_getTransactionReceipt", [hash]))?.status, { timeout: 15_000 })
    .toBe("0x1");
}

/** Sends a call from the borrower straight to the chain, as the borrower would from another app. Anvil only. */
async function asBorrower(to: Address, data: Hex) {
  await rpc("anvil_impersonateAccount", [borrower]);
  const hash = await rpc<Hex>("eth_sendTransaction", [{ from: borrower, to, data, gas: "0x2dc6c0" }]);
  await succeeded(hash);
}

test.describe.configure({ mode: "serial" });

// Every Anvil dev account carries an EIP-7702 delegation on Base (public keys, taken over long ago), so Aave
// would check its signatures through the delegate, which refuses them. A page test needs a plain wallet, so the
// borrower's code is cleared on the fork. (FORK_FACTS, Aave.)
test.beforeAll(async () => {
  await rpc("anvil_setCode", [borrower, "0x"]);
});

test("the loan has no rule: Guard off, the trigger warning, and setup needs the consent box", async ({ page }) => {
  expect(borrower).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await openLoan(page);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 20_000 });
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  // The default trigger 1.15 is above the loan's health factor, about 1.10 (R53).
  await expect(page.getByTestId("trigger-warning")).toHaveText("Your loan is already below this, so Tutela can step in right away.");
  // The trigger cannot go under 1.12.
  await setRange(page, "#trigger", 1.05);
  await expect(page.getByTestId("trigger-value")).toHaveText("1.12");
  await expect(page.getByTestId("trigger-warning")).toBeVisible();
  // The slider bounds are the contract's own values, read from it here and not typed in the page.
  const guard = (JSON.parse(readFileSync(path.join(process.cwd(), "..", "config", "deployments", "fork.json"), "utf8")) as { guard: Address }).guard;
  const constants = parseAbi(["function MIN_TRIGGER() view returns (uint256)", "function MAX_TRIGGER() view returns (uint256)", "function MIN_TARGET_ABOVE_TRIGGER() view returns (uint256)", "function MAX_TARGET() view returns (uint256)"]);
  const read = async (name: "MIN_TRIGGER" | "MAX_TRIGGER" | "MIN_TARGET_ABOVE_TRIGGER" | "MAX_TARGET") =>
    Number(await rpcClient.readContract({ address: guard, abi: constants, functionName: name })) / 1e18;
  const [minTrigger, maxTrigger, gap, maxTarget] = [await read("MIN_TRIGGER"), await read("MAX_TRIGGER"), await read("MIN_TARGET_ABOVE_TRIGGER"), await read("MAX_TARGET")];
  expect(await page.locator("#trigger").getAttribute("min")).toBe(String(minTrigger));
  expect(await page.locator("#trigger").getAttribute("max")).toBe(String(maxTrigger));
  expect(Number(await page.locator("#target").getAttribute("min"))).toBeCloseTo(minTrigger + gap, 5);
  expect(await page.locator("#target").getAttribute("max")).toBe(String(maxTarget));
  // The card says what the guard can do: the trigger, the stock, the guard limit, then the target.
  await expect(page.getByTestId("rule-statement")).toHaveText(
    "If your health factor falls below 1.12, the guard can sell some of your NVDAc and repay your loan. It can use up to 10 NVDAc.",
  );
  await expect(page.getByTestId("setup-aim")).toHaveText("It tries to bring your health factor back to about 1.25.");
  await expect(page.getByRole("heading", { name: "Your wallet will ask you three times" })).toBeVisible();
  await expect(page.getByTestId("setup-steps").getByRole("listitem")).toHaveCount(3);
  // Not connected: the start button says why it cannot run, beside it, and the button under the plate is not there.
  const start = page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Connect wallet to start.");
  await expect(page.getByTestId("plate-setup")).toHaveCount(0);
  await connectWallet(page);
  // The owner: "Turn on the guard" under the Guard off plate takes them to the form.
  await page.getByTestId("plate-setup").click();
  await expect(page.locator("#guard-setup")).toBeFocused();
  await expect(page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" })).toBeDisabled();
  await expect(page.getByText("Tick the box above to continue.")).toBeVisible();
  // The consent box: unchecked by default, the exact text, and a link to the Terms page.
  const box = page.getByLabel(CONSENT);
  await expect(box).not.toBeChecked();
  await expect(page.getByRole("main").getByRole("link", { name: "Terms", exact: true })).toHaveAttribute("href", "/terms");
  await box.check();
  await expect(page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" })).toBeEnabled();
  await box.uncheck();
  await expect(page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" })).toBeDisabled();
  // The three caps come from docs/guard-limits.json (distinct numbers: band, fee, tip).
  const limits = JSON.parse(readFileSync(path.join(process.cwd(), "..", "docs", "guard-limits.json"), "utf8")) as { bandCeilingBps: number; feeBps: number; tipMaxBps: number };
  await expect(page.getByTestId("limits-text").getByRole("listitem")).toHaveText([
    `Tutela's fee: up to ${limits.feeBps / 100}% of the amount repaid`,
    `Tip to whoever runs the rescue: up to ${limits.tipMaxBps / 100}% of the amount repaid`,
    `The stock may sell for up to ${limits.bandCeilingBps / 100}% below the market price`,
  ]);
});

test("setup takes two signatures and one transaction; an allowance under one slice never shows Guard on", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  await runSetup(page, "0.01");
  await expect(page.getByTestId("plate-trigger")).toHaveText("1.15", { timeout: 20_000 });
  await expect(page.getByTestId("plate-target")).toHaveText("1.25", { timeout: 20_000 });
  await expect(page.getByTestId("plate-stock")).toHaveText("NVDAc", { timeout: 20_000 });
  await expect(page.getByTestId("plate-allowance")).toHaveText("0.01 NVDAc", { timeout: 20_000 });
  // Fork case 3: allowance below one minimum slice.
  await expect(page.getByTestId("guard-plate")).toHaveText("Guard limit too low", { timeout: 20_000 });
  await expect(page.getByTestId("guard-banner")).toContainText("Your guard limit is too low. It has 0.01 NVDAc left, but the smallest sale is ", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard cannot act", { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "On", exact: true })).toHaveAttribute("aria-pressed", "false");
  await expect(page.getByRole("button", { name: "Off", exact: true })).toHaveAttribute("aria-pressed", "false");
  const state = await wallet(page);
  expect(state.signed).toBe(2);
  expect(state.hashes).toHaveLength(1);
  await keepHashes(page);
  await page.screenshot({ path: "../logs/loan-guard.png", fullPage: true });
});

test("top-up takes one signature and one transaction and the status becomes Guard on", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  await page.getByTestId("guard-banner").getByRole("button", { name: "Raise limit" }).click();
  await expect(page.locator("#topup")).toHaveValue("10");
  await page.getByRole("region", { name: "Raise the guard limit" }).getByRole("button", { name: "Raise limit" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard limit is now 10 NVDAc.", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 20_000 });
  await expect(page.getByTestId("guard-banner")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("plate-allowance")).toHaveText("10 NVDAc", { timeout: 20_000 });
  const state = await wallet(page);
  expect(state.signed).toBe(1);
  expect(state.hashes).toHaveLength(1);
  await keepHashes(page);
});

test("change rule is one transaction with no signature; Raise limit is not offered while the guard limit is fine", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  await expect(page.getByTestId("guard-banner")).toHaveCount(0);
  await page.getByRole("button", { name: "Change settings" }).click();
  await setRange(page, "#trigger", 1.2);
  await page.getByRole("region", { name: "Change settings" }).getByRole("button", { name: "Change settings" }).click();
  await expect(page.getByTestId("guard-message")).toContainText("trigger 1.20, target 1.25", { timeout: 20_000 });
  await expect(page.getByTestId("plate-trigger")).toHaveText("1.20", { timeout: 20_000 });
  expect((await wallet(page)).signed).toBe(0);
  await keepHashes(page);
});

// The warning before a feed pause (the clock is the server's fixed one: Thanksgiving by default, or TUTELA_VERIFY_NOW).
// The loan is at about 1.10 and the weekend estimate is Aave's price or the recorded perp mark, so the numbers come
// from the page's own text and the expected prefill is computed from them.
const BANNED = /safe|guarantee|insur|protected/i;
// A verify run with its own fixed clock (a Friday, TUTELA_VERIFY_NOW) is before the pause: the warning is about the stress,
// the stress is the largest reopen fall of the committed gap history (the server reads it; the test reads the same file). On the default clock the feeds are paused and it is about the perp estimate.
const beforePause = Boolean(process.env.TUTELA_VERIFY_NOW);
const ruleReader = parseAbi(["function ruleOf(address borrower) view returns ((uint256 trigger, uint256 target, uint256 guardedStock, bool active))"]);

async function storedTrigger(): Promise<number> {
  const guard = (JSON.parse(readFileSync(path.join(process.cwd(), "..", "config", "deployments", "fork.json"), "utf8")) as { guard: Address }).guard;
  const rule = await rpcClient.readContract({ address: guard, abi: ruleReader, functionName: "ruleOf", args: [borrower] });
  return Math.round(Number(rule.trigger / 10n ** 16n));
}

async function setRuleTrigger(page: Page, trigger: number, target?: number) {
  await page.getByRole("button", { name: "Change settings" }).click();
  await setRange(page, "#trigger", trigger);
  if (target !== undefined) await setRange(page, "#target", target);
  await page.getByRole("region", { name: "Change settings" }).getByRole("button", { name: "Change settings" }).click();
  await expect(page.getByTestId("plate-trigger")).toHaveText(trigger.toFixed(2), { timeout: 20_000 });
}

test("the warning with a trigger the button would not raise: the server's numbers, the plain line, no button, no banned word", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  // A trigger well above the number the warning is about, so the button would not raise it on either clock.
  await setRuleTrigger(page, 1.3);
  await keepHashes(page);
  const warning = page.getByTestId("weekend-warning");
  await expect(warning).toBeVisible({ timeout: 20_000 });
  const text = await warning.innerText();
  expect(text).toContain("Your trigger is 1.30.");
  expect(text).toContain("a liquidator can act before the guard");
  expect(text).not.toMatch(BANNED);
  if (beforePause) {
    expect(text).toMatch(/^Aave's stock prices pause at \w+ \d\d:\d\d ET and resume at \w+ \d\d:\d\d ET\. Your health factor at \w+ \d\d:\d\d ET is \d\.\d\d\. If your stocks reopened \d+(\.\d+)?% lower \(the largest reopen fall of any of the 8 stocks, [^)]+\), it would be \d\.\d\d\./);
    expect(text).toContain("A higher trigger makes the guard act while prices are still live.");
    // The largest reopen fall leaves the loan (about 1.10) above 1.00: no liquidation line.
    expect(text).not.toContain("could be liquidated at the reopen");
  } else {
    expect(text).toMatch(/^Aave's stock prices are paused until \w+ \d\d:\d\d ET\. On weekend futures prices, your health factor would be about \d\.\d\d\. This is an estimate, not Aave's number\./);
    expect(text).toContain("so the guard waits for it.");
  }
  await expect(page.getByTestId("raise-trigger")).toHaveCount(0);
  if (beforePause) {
    await expect(page.getByTestId("raise-trigger-none")).toHaveText("Your current trigger is already above the estimate used here, so this button would not raise it.");
  } else {
    // During the pause there is no button and no line about it.
    await expect(page.getByTestId("raise-trigger-none")).toHaveCount(0);
  }
  await page.screenshot({ path: "../logs/weekend-warning-none.png", fullPage: true });
  // Put the rule back for the next tests.
  await setRuleTrigger(page, 1.2, 1.25);
  await keepHashes(page);
});

test("Raise my trigger: disabled with no wallet, prefilled, states its effect, editable, one setRule transaction that raises the stored trigger", async ({ page }) => {
  test.skip(!beforePause, "the button exists only before the pause, while prices are live: run with TUTELA_VERIFY_NOW");
  await openLoan(page);
  await connectWallet(page);
  await setRuleTrigger(page, 1.12);
  await keepHashes(page);
  await page.reload();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  const warning = page.getByTestId("weekend-warning");
  await expect(warning).toBeVisible({ timeout: 20_000 });
  expect(await warning.innerText()).not.toMatch(BANNED);
  const warningText = await warning.innerText();
  const live = Number((/Your health factor at [^.]+? is (\d\.\d{2})\./.exec(warningText) ?? [])[1]);
  expect(live).toBeGreaterThan(0);
  const stressPercent = Number((/reopened (\d+(?:\.\d+)?)% lower/.exec(warningText) ?? [])[1]);
  const gapFile = JSON.parse(readFileSync(path.join(process.cwd(), "..", "backend", "internal", "gap", "gap-history.json"), "utf8")) as { largestFall: { percent: string } };
  expect(stressPercent).toBe(-Number(gapFile.largestFall.percent));
  // The trigger is the live health factor plus 0.05 (at most 1.35); the target is the trigger plus 0.10 or the
  // smallest target that keeps the stressed health factor at the old trigger 1.12, whichever is higher (at most 1.60).
  const expected = Math.min(Math.round(live * 100) + 5, 135);
  const expectedTarget = Math.min(Math.max(expected + 10, Math.ceil((112 * 10000) / (10000 - Math.round(stressPercent * 100)))), 160);
  expect(expected).toBeGreaterThan(112);
  // The wallet is not connected after the reload: the button is there but cannot be pressed.
  await expect(page.getByTestId("raise-trigger")).toBeDisabled();
  await connectWallet(page);
  await expect(page.getByTestId("raise-trigger")).toBeEnabled();
  await page.screenshot({ path: "../logs/weekend-warning.png", fullPage: true });
  await page.getByTestId("raise-trigger").click();
  // Both values are shown in the change-rule form and the borrower can edit them.
  await expect(page.getByTestId("trigger-value")).toHaveText((expected / 100).toFixed(2));
  const targetShown = Number(await page.getByTestId("target-value").innerText());
  expect(targetShown).toBeCloseTo(expectedTarget / 100, 5);
  // The new trigger is above the health factor now (about 1.10): the effect is stated before signing, with no amount.
  const effect = page.getByTestId("raise-effect");
  await expect(effect).toContainText("This trigger is above your health factor now, so the guard will sell part of your NVDAc right away, for a fee of");
  await expect(effect).toContainText("plus the sale price impact. The amount depends on the market at that moment.");
  await expect(effect).toContainText(`The sale aims at your new target ${targetShown.toFixed(2)}.`);
  // At this target the stress does not reach the old trigger, so there is no extra line.
  await expect(page.getByTestId("raise-stress-note")).toHaveCount(0);
  await setRange(page, "#trigger", (expected - 1) / 100);
  await expect(page.getByTestId("trigger-value")).toHaveText(((expected - 1) / 100).toFixed(2));
  await setRange(page, "#trigger", expected / 100);
  const before = (await wallet(page)).hashes.length;
  await page.getByRole("region", { name: "Change settings" }).getByRole("button", { name: "Change settings" }).click();
  await expect(page.getByTestId("guard-message")).toContainText(`trigger ${(expected / 100).toFixed(2)}`, { timeout: 20_000 });
  await expect(page.getByTestId("plate-trigger")).toHaveText((expected / 100).toFixed(2), { timeout: 20_000 });
  const state = await wallet(page);
  expect(state.signed).toBe(0);
  expect(state.hashes).toHaveLength(before + 1);
  expect(await storedTrigger()).toBe(expected);
  // The page has read the guard again: the line states the amounts from the guard's own previewProtect, none from the page.
  await expect(page.getByTestId("after-setrule")).toHaveText(
    /^Protect can run now: the guard would sell about \d+(\.\d+)? NVDAc to repay about \d+(\.\d+)? USDC\. The amount depends on the market at that moment\.$/,
    { timeout: 20_000 },
  );
  await page.screenshot({ path: "../logs/weekend-warning-confirmed.png", fullPage: true });
  await keepHashes(page);
  // Put the rule back for the next tests.
  await setRuleTrigger(page, 1.2, 1.25);
  expect(await storedTrigger()).toBe(120);
  await keepHashes(page);
});

test("fork case 1: permissions removed shows its own status and Fix the guard turns it back on", async ({ page }) => {
  // The borrower removes the Giver's approval on Aave, outside Tutela.
  await asBorrower(spoke, encodeFunctionData({ abi: parseAbi(["function setUserPositionManager(address positionManager, bool approve)"]), functionName: "setUserPositionManager", args: [giver, false] }));
  await openLoan(page);
  await connectWallet(page);
  await expect(page.getByTestId("guard-plate")).toHaveText("Guard cannot act", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard cannot act", { timeout: 20_000 });
  await expect(page.getByTestId("guard-banner")).toContainText(
    "The guard lost its permission on Aave, so it can't step in. Turn it off and on again to fix this. Your trigger stays at 1.20 and your target at 1.25. Your guard limit will be 10 NVDAc.",
  );
  await page.getByRole("button", { name: "Fix the guard" }).click();
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off. Check your settings and turn it on again.", { timeout: 20_000 });
  // The old trigger and target are filled in and the allowance is back to the default.
  await expect(page.getByTestId("trigger-value")).toHaveText("1.20");
  await expect(page.getByTestId("target-value")).toHaveText("1.25");
  await expect(page.locator("#allowance")).toHaveValue("10");
  await expect(page.getByText("Guard limit resets to the default")).toBeVisible();
  await runSetup(page, null);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 20_000 });
  await keepHashes(page);
});

test("fork case 1b: the Taker permission removed alone says the guard cannot act and why, and Fix the guard turns it back on", async ({ page }) => {
  // Only the Taker's approval goes; the Giver's stays.
  await asBorrower(spoke, encodeFunctionData({ abi: parseAbi(["function setUserPositionManager(address positionManager, bool approve)"]), functionName: "setUserPositionManager", args: [taker, false] }));
  await openLoan(page);
  await connectWallet(page);
  await expect(page.getByTestId("guard-plate")).toHaveText("Guard cannot act", { timeout: 20_000 });
  await expect(page.getByTestId("guard-banner")).toContainText(
    "The guard lost its permission on Aave, so it can't step in. Turn it off and on again to fix this. Your trigger stays at 1.20 and your target at 1.25. Your guard limit will be 10 NVDAc.",
  );
  await page.getByRole("button", { name: "Fix the guard" }).click();
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off. Check your settings and turn it on again.", { timeout: 20_000 });
  await runSetup(page, null);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 20_000 });
  await keepHashes(page);
});

test("fork case 2: stock below one minimum slice shows Not enough stock, with Deposit more and Change guarded stock", async ({ page }) => {
  await prepareSecondStock();
  await openLoan(page);
  await connectWallet(page);
  // Switch the guarded stock: revoke, then setup with the small stock.
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 20_000 });
  await page.getByRole("radio", { name: "AAPLc" }).click();
  await runSetup(page, null);
  await expect(page.getByTestId("guard-plate")).toHaveText("Not enough stock", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard cannot act", { timeout: 20_000 });
  const banner = page.getByTestId("guard-banner");
  await expect(banner).toContainText("There isn't enough AAPLc left for the guard to step in. Deposit more, or choose another stock.", { timeout: 20_000 });
  await expect(banner.getByRole("button", { name: "Deposit more AAPLc" })).toBeVisible({ timeout: 20_000 });
  await expect(banner.getByRole("button", { name: "Change guarded stock" })).toBeVisible({ timeout: 20_000 });
  await expect(banner.getByRole("button", { name: "Raise limit" })).toHaveCount(0, { timeout: 20_000 });
  await keepHashes(page);
});

test("turn guard off: one signature and one transaction", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("You'll sign once, then send one transaction.");
  // The page cannot read the guard again after the transaction: it never falls back to "Guard on".
  await page.route("**/api/guard/**", (route) => route.abort());
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("guard-message")).toHaveText("Your turn-off went through. This page has not read the guard again yet.", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard state not known");
  await expect(page.getByRole("button", { name: "On", exact: true })).toHaveAttribute("aria-pressed", "false");
  await page.unroute("**/api/guard/**");
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 20_000 });
  // No live rule: no weekend warning and no button.
  await expect(page.getByTestId("weekend-warning")).toHaveCount(0);
  await expect(page.getByTestId("raise-trigger")).toHaveCount(0);
  const state = await wallet(page);
  expect(state.signed).toBe(1);
  expect(state.hashes).toHaveLength(1);
  await keepHashes(page);
});

test("a network switch in the middle of a flow sends nothing more: setup Send and turn off (sign, then send)", async ({ page }) => {
  const REFUSAL = "Switch your wallet to Base and try again. Nothing was sent.";
  await openLoan(page);
  await connectWallet(page);
  // An earlier test leaves a small AAPLc holding as the last guarded stock; a guard on it cannot act, so pick the large one.
  await page.getByRole("radio", { name: "NVDAc" }).click();
  await page.getByLabel(CONSENT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract.");
  // The wallet moves to another network without telling the page; the Send button still looks live.
  await setWallet(page, { chain: "0x1" });
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText(REFUSAL);
  expect((await wallet(page)).hashes).toHaveLength(0);
  await setWallet(page, { chain: null });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is on.", { timeout: 20_000 });
  expect((await wallet(page)).hashes).toHaveLength(1);

  // Turn off: the network changes right after the signature, before the transaction.
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await setWallet(page, { chainAfterSign: "0x1" });
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("flow-text")).toHaveText(REFUSAL);
  expect((await wallet(page)).hashes).toHaveLength(1);
  await setWallet(page, { chain: null });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 20_000 });
  await keepHashes(page);
});

test("a turn-off whose receipt cannot be read is not a failure, and a read of the guard makes it known", async ({ page }) => {
  // The page waits 30 s for the receipt before it says that the result is not known.
  test.setTimeout(150_000);
  await openLoan(page);
  await connectWallet(page);
  await runSetup(page, null);
  await expect(page.getByTestId("plate-trigger")).toBeVisible({ timeout: 20_000 });
  await page.route("**/api/guard/**", (route) => route.abort());
  await setWallet(page, { hideReceipts: true });
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("result-unknown")).toContainText("The transaction to turn off the guard was sent, but we don't know the result yet.", { timeout: 50_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard state not known");
  await expect(page.getByRole("button", { name: "Keep guard on" })).toHaveCount(0);
  await expect(page.getByTestId("flow-text")).toHaveCount(0);
  // Nothing more can be sent until the result is known; a check that cannot read the guard keeps it so.
  await expect(page.getByRole("button", { name: "Turn guard off" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Change settings" })).toBeDisabled();
  await page.getByRole("button", { name: "Check again" }).click();
  await expect(page.getByTestId("result-locked")).toHaveText("We still can't check it, so this page stays locked. Try again later.");
  // A disconnect in the header, and a connect again, never end the lock nor its notice, and never let a second send through.
  await page.getByTestId("wallet-chip").click();
  await page.getByRole("menuitem", { name: "Disconnect" }).click();
  await expect(page.getByRole("banner").getByRole("button", { name: "Connect wallet" })).toBeFocused();
  await expect(page.getByTestId("result-unknown")).toContainText("The transaction to turn off the guard was sent, but we don't know the result yet.");
  await expect(page.getByRole("button", { name: "Turn guard off" })).toBeDisabled();
  await connectWallet(page);
  await expect(page.getByTestId("result-unknown")).toContainText("The transaction to turn off the guard was sent, but we don't know the result yet.");
  await expect(page.getByRole("button", { name: "Turn guard off" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Change settings" })).toBeDisabled();
  expect((await wallet(page)).hashes).toHaveLength(2);
  await page.unroute("**/api/guard/**");
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 20_000 });
  await expect(page.getByTestId("result-unknown")).toHaveCount(0);
  await keepHashes(page);
});

test("error states: wallet rejected, transaction failed, wrong network", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  await page.getByLabel(CONSENT).check();

  // Rejected in the wallet: nothing changed, and Try again is offered.
  await setWallet(page, { rejectNext: true });
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("You cancelled the request. Nothing changed.");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();

  // The transaction fails: the page says so with the wallet's reason.
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await setWallet(page, { failNext: true });
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("flow-text")).toContainText("The transaction failed:");
  await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
  await page.getByRole("button", { name: "Back", exact: true }).click();

  // Wrong network in the middle of setup: every step button is off and the line says what to do; back on Base, the flow goes on.
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByRole("button", { name: "Sign in your wallet" })).toBeEnabled();
  await setWallet(page, { chain: "0x1" });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  await expect(page.getByTestId("wrong-network")).toHaveText("Switch your wallet to Base.");
  await expect(page.getByRole("button", { name: "Sign in your wallet" })).toBeDisabled();
  await setWallet(page, { chain: null });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  await expect(page.getByRole("button", { name: "Sign in your wallet" })).toBeEnabled();
  await page.getByRole("button", { name: "Back", exact: true }).click();

  // Wrong network: writes stay off and the page says what to do.
  await setWallet(page, { chain: "0x1" });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  await expect(page.getByTestId("wrong-network")).toHaveText("Switch your wallet to Base.");
  await page.getByLabel(CONSENT).check();
  const start = page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" });
  await expect(start).toBeDisabled();
  await expect(start).toHaveAccessibleDescription("Connect wallet to start.");
});

test("withdraw is blocked under 1.4 and allowed above; repay lifts the health factor", async ({ page }) => {
  await openLoan(page);
  await connectWallet(page);
  const before = Number(await page.getByTestId("health-factor").innerText());
  expect(before).toBeLessThan(1.4);

  // A slow health-after read: the withdraw button stays off until the read for the exact amount returns, and a click in between sends nothing (R22).
  let delayMs = 1500;
  await page.route("**/api/after/**", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    await route.continue();
  });
  const withdrawButton = page.getByRole("button", { name: "Withdraw stock" });
  await page.getByRole("tab", { name: "Withdraw" }).click();
  await page.getByRole("region", { name: "Repay, withdraw and deposit" }).getByRole("radio", { name: "NVDAc" }).click();
  await page.locator("#money-amount").fill("0.001");
  await expect(withdrawButton).toBeDisabled({ timeout: 500 });
  await expect(page.getByTestId("money-reason")).toHaveText("Reading the health factor after.");
  await withdrawButton.click({ force: true });
  expect((await wallet(page)).hashes).toHaveLength(0);
  await expect(page.getByTestId("withdraw-blocked")).toBeVisible({ timeout: 10_000 });
  await expect(withdrawButton).toBeDisabled();
  expect((await wallet(page)).hashes).toHaveLength(0);
  delayMs = 0;
  await page.locator("#money-amount").fill("1");
  await expect(page.getByTestId("withdraw-blocked")).toHaveText("This would take your health factor under 1.4. Withdraw less.");
  await expect(page.getByRole("button", { name: "Withdraw stock" })).toBeDisabled();

  await page.getByRole("tab", { name: "Repay" }).click();
  await page.locator("#money-amount").fill("900");
  await expect(page.getByTestId("health-after-value")).not.toHaveText("–");
  await page.getByRole("button", { name: /^Repay [\d.]+ USDC$/ }).click();
  await expect(page.getByTestId("money-message")).toHaveText("Repay done: 900 USDC.", { timeout: 20_000 });
  await expect.poll(async () => Number(await page.getByTestId("health-factor").innerText()), { timeout: 20_000 }).toBeGreaterThan(1.4);

  await page.getByRole("tab", { name: "Withdraw" }).click();
  await page.getByRole("region", { name: "Repay, withdraw and deposit" }).getByRole("radio", { name: "NVDAc" }).click();
  await page.locator("#money-amount").fill("1");
  await expect(page.getByTestId("health-after-value")).not.toHaveText("–");
  await expect(page.getByTestId("withdraw-blocked")).toHaveCount(0);
  await page.getByRole("button", { name: "Withdraw stock" }).click();
  await expect(page.getByTestId("money-message")).toHaveText("Withdraw done: 1 NVDAc.", { timeout: 20_000 });

  // Small then large, fast: the small amount is allowed, the large one is not, and the old "allowed" never carries over.
  await page.locator("#money-amount").fill("0.5");
  await expect(withdrawButton).toBeEnabled({ timeout: 10_000 });
  delayMs = 2000;
  await page.locator("#money-amount").fill("9");
  await expect(withdrawButton).toBeDisabled({ timeout: 500 });
  await withdrawButton.click({ force: true });
  await expect(page.getByTestId("withdraw-blocked")).toBeVisible({ timeout: 10_000 });
  await expect(withdrawButton).toBeDisabled();
  await expect(page.getByTestId("money-message")).not.toContainText("Withdraw done: 9");

  // The network changes while the last re-read is still on its way: nothing is sent and the page does not say done.
  delayMs = 2500;
  await page.locator("#money-amount").fill("0.5");
  await expect(withdrawButton).toBeEnabled({ timeout: 15_000 });
  const sentBefore = (await wallet(page)).hashes.length;
  await withdrawButton.click();
  await setWallet(page, { chain: "0x1" });
  await expect(page.getByTestId("money-message")).toHaveText("Switch your wallet to Base and try again. Nothing was sent.", { timeout: 15_000 });
  expect((await wallet(page)).hashes).toHaveLength(sentBefore);

  // Repay: the network changes between the approval and the repay. The approval went out, the repay did not.
  await setWallet(page, { chain: null });
  await page.evaluate(() => (window as unknown as { __wallet: WalletState }).__wallet.emit("chainChanged"));
  delayMs = 0;
  await page.getByRole("tab", { name: "Repay" }).click();
  await page.locator("#money-amount").fill("10");
  await expect(page.getByRole("button", { name: /^Repay [\d.]+ USDC$/ })).toBeEnabled({ timeout: 15_000 });
  await setWallet(page, { chainAfterSend: "0x1" });
  await page.getByRole("button", { name: /^Repay [\d.]+ USDC$/ }).click();
  await expect(page.getByTestId("money-message")).toHaveText("Switch your wallet to Base and try again. Nothing was sent.", { timeout: 15_000 });
  expect((await wallet(page)).hashes).toHaveLength(sentBefore + 1);
  await expect(page.getByTestId("money-message")).not.toContainText("Repay done");
  await keepHashes(page);
});

test("the calldata of every write ends with the Builder Code", async () => {
  expect(written.length).toBeGreaterThanOrEqual(7);
  for (const hash of written) {
    const tx = await rpc<{ input: string }>("eth_getTransactionByHash", [hash]);
    expect(tx.input.toLowerCase().endsWith(SUFFIX.slice(2).toLowerCase()), `transaction ${hash}`).toBe(true);
  }
});

/**
 * Gives the borrower a small supply of a second stock (AAPLc) so the page has a stock whose supply is below one
 * minimum slice. The fork-only stand-in token replaces the stock's native token, as the stage command does for NVDAc.
 */
async function prepareSecondStock() {
  const reserveAbi = parseAbi(["function getReserve(uint256 reserveId) view returns ((address underlying, address hub, uint16 assetId, uint8 decimals, uint24 collateralRisk, uint8 flags, uint32 dynamicConfigKey))"]);
  const reserve = await rpcClient.readContract({ address: spoke, abi: reserveAbi, functionName: "getReserve", args: [0n] });
  const token = reserve.underlying;
  const artifact = JSON.parse(readFileSync(path.join(process.cwd(), "..", "out", "StandInStockToken.sol", "StandInStockToken.json"), "utf8")) as { deployedBytecode: { object: string } };
  await rpc("anvil_setCode", [token, artifact.deployedBytecode.object]);
  const tokenAbi = parseAbi(["function mint(address to, uint256 amount)", "function approve(address spender, uint256 amount) returns (bool)"]);
  const spokeAbi = parseAbi(["function supply(uint256 reserveId, uint256 amount, address onBehalfOf) returns (uint256, uint256)"]);
  await rpc("anvil_impersonateAccount", [borrower]);
  const client = createWalletClient({ transport: http(RPC) });
  const send = async (to: Address, data: Hex) => {
    const hash = await client.request({ method: "eth_sendTransaction", params: [{ from: borrower, to, data, gas: "0x2dc6c0" }] });
    await succeeded(hash as Hex);
  };
  await send(token, encodeFunctionData({ abi: tokenAbi, functionName: "mint", args: [hub, 10n ** 18n] }));
  await send(token, encodeFunctionData({ abi: tokenAbi, functionName: "mint", args: [borrower, 100_000n] })); // 0.001 AAPLc
  await send(token, encodeFunctionData({ abi: tokenAbi, functionName: "approve", args: [spoke, 2n ** 256n - 1n] }));
  await send(spoke, encodeFunctionData({ abi: spokeAbi, functionName: "supply", args: [0n, 100_000n, borrower] }));
}
