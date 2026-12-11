import { CONSENT_TEXT } from "../lib/consent";
import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "./capture";
import { createPublicClient, http, parseAbi, type Address, type Hex } from "viem";
import { builderCodeSuffix } from "../lib/builderCode";
import { installWallet, RPC, rpc, wallet } from "./wallet";

// Ticket 20 on the local copy of Base: the borrow screen, driven the way a user does, with a wallet that signs on
// Anvil. scripts/page-path.sh stages a new borrower (Anvil dev account 4) in STAGED_BORROW_ACCOUNT: 10 stand-in NVDAc in
// its wallet, no deposit and no debt. The tests run in order and build on each other. Every expected number here is
// computed from chain reads in this file, never from the page.
const account = (process.env.STAGED_BORROW_ACCOUNT ?? "") as Address;
const CONSENT =
  "I confirm I am not a US person and am eligible under my local law.";
// The Builder Code suffix every write must end with: built from the Builder Code in the shared config, the file the page
// reads (config/tutela.json for the fork), never from a constant here. lib/builderCode.test.ts holds the hand-written encoding.
const sharedConfig = JSON.parse(readFileSync(path.join(process.cwd(), "..", "config", "tutela.json"), "utf8")) as { builderCode: { value: string } };
const SUFFIX = builderCodeSuffix(sharedConfig.builderCode.value).slice(2);
const spoke = "0x17905Db0e4A3514467539956c084180616AE7B8D" as const;
const hub = "0xa4d5947Eb727A052bae69C593FfC84247EC9864E" as const;
const NVDAC = 5n;
const USDC = 7n;
const DEPOSIT_UNITS = 10_000_000n; // 0.1 NVDAc (8 decimals)

const chain = createPublicClient({ transport: http(RPC) });
const spokeAbi = parseAbi([
  "struct DynamicConfig { uint16 collateralFactor; uint32 maxLiquidationBonus; uint16 liquidationFee; }",
  "struct Reserve { address underlying; address hub; uint16 assetId; uint8 decimals; uint24 collateralRisk; uint8 flags; uint32 dynamicConfigKey; }",
  "struct AccountData { uint256 riskPremium; uint256 avgCollateralFactor; uint256 healthFactor; uint256 totalCollateralValue; uint256 totalDebtValueRay; uint256 activeCollateralCount; uint256 borrowCount; }",
  "function ORACLE() view returns (address)",
  "function getReserve(uint256 reserveId) view returns (Reserve)",
  "function getDynamicReserveConfig(uint256 reserveId, uint32 key) view returns (DynamicConfig)",
  "function getUserAccountData(address user) view returns (AccountData)",
]);
const oracleAbi = parseAbi(["function getReservePrice(uint256 reserveId) view returns (uint256)"]);
const hubAbi = parseAbi(["function getAssetDrawnRate(uint256 assetId) view returns (uint256)"]);

/** USDC borrowed (6 decimals) that leaves the health factor of a fresh 0.1 NVDAc deposit at `target` (a number such as 1.6). */
async function borrowFor(target: number): Promise<bigint> {
  const oracle = await chain.readContract({ address: spoke, abi: spokeAbi, functionName: "ORACLE" });
  const price = await chain.readContract({ address: oracle, abi: oracleAbi, functionName: "getReservePrice", args: [NVDAC] });
  const reserve = await chain.readContract({ address: spoke, abi: spokeAbi, functionName: "getReserve", args: [NVDAC] });
  const config = await chain.readContract({ address: spoke, abi: spokeAbi, functionName: "getDynamicReserveConfig", args: [NVDAC, reserve.dynamicConfigKey] });
  // value in USD (price has 8 decimals) times the collateral factor in basis points, over the target; USDC has 6 decimals.
  const weightedUsdMicro = (DEPOSIT_UNITS * price * BigInt(config.collateralFactor)) / (10n ** 8n * 10_000n) / 10n ** 2n;
  return (weightedUsdMicro * 1000n) / BigInt(Math.round(target * 1000));
}

const fmt = (units: bigint) => `${units / 1_000_000n}.${(units % 1_000_000n).toString().padStart(6, "0")}`;
const floor2 = (wad: bigint) => `${wad / 10n ** 18n}.${((wad % 10n ** 18n) / 10n ** 16n).toString().padStart(2, "0")}`;

async function openBorrow(page: Page) {
  await installWallet(page, account);
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  await page.goto(`/borrow/${account}`);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
}

async function connectWallet(page: Page) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toContainText(account.slice(0, 6));
}

async function succeeded(hash: string) {
  await expect
    .poll(async () => (await rpc<{ status: string } | null>("eth_getTransactionReceipt", [hash]))?.status, { timeout: 15_000 })
    .toBe("0x1");
}

test.describe.configure({ mode: "serial" });

// Every Anvil dev account carries an EIP-7702 delegation on Base, so Aave would check its signatures through the
// delegate, which refuses them. A page test needs a plain wallet, so the account's code is cleared on the fork.
test.beforeAll(async () => {
  expect(account).toMatch(/^0x[0-9a-fA-F]{40}$/);
  await rpc("anvil_setCode", [account, "0x"]);
});

test("the borrow entry shows a connect prompt and no form; after a connect it opens that wallet's screen", async ({ page }) => {
  await installWallet(page, account);
  await page.goto("/borrow");
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole("heading", { name: "Borrow USDC against your stock." })).toBeVisible();
  await expect(page.getByLabel("1. Stock to deposit")).toHaveCount(0);
  await expect(page.getByLabel("2. USDC to borrow")).toHaveCount(0);
  await page.getByRole("region", { name: "Borrow USDC against your stock" }).getByRole("button", { name: "Connect wallet" }).click();
  await expect(page).toHaveURL(new RegExp(`/borrow/${account}$`, "i"), { timeout: 20_000 });
});

test("the screen is labelled, shows the cost box from Aave and the shared limits, and needs the eligibility box", async ({ page }) => {
  await openBorrow(page);
  await expect(page.getByText("Replay on a copy of Base").first()).toBeVisible();
  // Aave's own rate, read from the hub here: a percent a year with two decimals, rounded down.
  const reserve = await chain.readContract({ address: spoke, abi: spokeAbi, functionName: "getReserve", args: [USDC] });
  const ray = await chain.readContract({ address: reserve.hub, abi: hubAbi, functionName: "getAssetDrawnRate", args: [BigInt(reserve.assetId)] });
  expect(reserve.hub.toLowerCase()).toBe(hub.toLowerCase());
  const hundredths = ray / 10n ** 23n;
  const apr = `${hundredths / 100n}.${(hundredths % 100n).toString().padStart(2, "0")}%`;
  const limits = JSON.parse(readFileSync(path.join(process.cwd(), "..", "docs", "guard-limits.json"), "utf8")) as { feeBps: number; tipMaxBps: number };
  const cost = page.getByTestId("cost-box");
  await expect(cost).toContainText(`Aave borrow rate${apr} a year`);
  await expect(cost).toContainText("Variable. It can change.");
  await expect(cost).toContainText(`Tutela fee${limits.feeBps / 100}% of the amount repaid`);
  await expect(cost).toContainText(`Rescue tipup to ${limits.tipMaxBps / 100}% of the amount repaid`);
  // Not connected: the primary button is the connect button, not a disabled borrow button.
  await expect(page.getByRole("button", { name: "Borrow", exact: true })).toHaveCount(0);
  await expect(page.getByRole("main").getByRole("button", { name: "Connect wallet" })).toBeVisible();
  // A new borrower has no loan yet: no link to turn the guard on (the loan page would say there is no loan).
  await expect(page.getByRole("link", { name: "Turn on the guard for this loan" })).toHaveCount(0);
  await expect(page.getByTestId("deposit-help")).toContainText("Connect your wallet to see your NVDAc.");
  await expect(page.getByTestId("deposit-help")).not.toContainText("unknown until");
  await connectWallet(page);
  const box = page.getByLabel(CONSENT);
  await expect(box).not.toBeChecked();
  await expect(page.getByTestId("deposit-wallet")).toHaveText("In wallet: 10 NVDAc");
});

test("a borrow under 1.4 is blocked with the reason, one above passes, and the health factor after matches the chain", async ({ page }) => {
  await openBorrow(page);
  await connectWallet(page);
  await page.getByLabel(CONSENT).check();
  await page.locator("#deposit-amount").fill("0.1");
  // Under the limit: a borrow sized for health factor 1.3.
  await page.locator("#borrow-amount").fill(fmt(await borrowFor(1.3)));
  const blocked = page.getByTestId("borrow-blocked");
  await expect(blocked).toContainText("This amount is too risky", { timeout: 20_000 });
  await expect(blocked).toContainText(/Your health factor would fall to 1\.[23]\d\. This site stops at 1\.40 to keep you further from liquidation\./);
  await expect(blocked).toContainText("Borrow less or deposit more.");
  await expect(page.getByTestId("health-after-value")).toHaveText(/^1\.[23]\d$/);
  await expect(page.getByRole("button", { name: "Deposit and borrow" })).toBeDisabled();
  // Just over the limit: allowed, with the little-room warning.
  await page.locator("#borrow-amount").fill(fmt(await borrowFor(1.45)));
  await expect(page.getByTestId("borrow-risk")).toContainText("This leaves little room", { timeout: 20_000 });
  await expect(page.getByTestId("borrow-blocked")).toHaveCount(0);
  // Above 1.50: sized for 1.6, no warning.
  await page.locator("#borrow-amount").fill(fmt(await borrowFor(1.6)));
  await expect(page.getByTestId("borrow-blocked")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("borrow-risk")).toHaveCount(0, { timeout: 20_000 });
  await expect(page.getByTestId("health-after-value")).toHaveText(/^1\.[56]\d$/, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Deposit and borrow" })).toBeEnabled();
  // Without the eligibility box the button stays off.
  await page.getByLabel(CONSENT).uncheck();
  await expect(page.getByRole("button", { name: "Tick the box above" })).toBeDisabled();
  await expect(page.getByText("Tick the box above to continue.")).toBeVisible();
});

test("deposit and borrow: four writes that end with the Builder Code, then Aave's health factor equals the one shown", async ({ page }) => {
  await openBorrow(page);
  await connectWallet(page);
  await page.getByLabel(CONSENT).check();
  await page.locator("#deposit-amount").fill("0.1");
  const borrow = await borrowFor(1.6);
  await page.locator("#borrow-amount").fill(fmt(borrow));
  await expect(page.getByTestId("health-after-value")).toHaveText(/^1\.[56]\d$/, { timeout: 20_000 });
  const shown = (await page.getByTestId("health-after-value").textContent()) ?? "";
  await expect(page.getByRole("link", { name: "Turn on the guard for this loan" })).toHaveCount(0);
  await page.getByRole("button", { name: "Deposit and borrow" }).click();
  // The last transaction confirmed: the page goes on to the loan page (a push: Back returns to the borrow page).
  await expect(page).toHaveURL(new RegExp(`/loan/${account}$`, "i"), { timeout: 40_000 });
  const card = page.getByTestId("loan-opened");
  await expect(card.getByRole("heading", { name: "Your loan is open" })).toBeVisible({ timeout: 30_000 });
  await expect(card).toContainText("Turn on the guard so Tutela can step in before liquidation.");
  await expect(page.getByText("This wallet has no stock loan on Aave yet.")).toHaveCount(0);
  const { hashes } = await wallet(page);
  // approve, supply, collateral switch, borrow.
  expect(hashes).toHaveLength(4);
  for (const hash of hashes) {
    await succeeded(hash);
    const tx = await rpc<{ input: Hex }>("eth_getTransactionByHash", [hash]);
    expect(tx.input.toLowerCase().endsWith(SUFFIX)).toBe(true);
  }
  // R36: Aave's own health factor after the real writes, rounded down to two decimals, is the number shown before.
  const data = await chain.readContract({ address: spoke, abi: spokeAbi, functionName: "getUserAccountData", args: [account] });
  expect(floor2(data.healthFactor)).toBe(shown);
  expect(data.borrowCount).toBe(1n);
  await page.screenshot({ path: "../logs/borrow.png", fullPage: true });
  // The card leads to the guard setup.
  await card.getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.locator("#guard-setup")).toBeFocused();
});

test("a second borrow goes on to the loan page with no loan-open card (the loan was already open); the guard setup completes; Back returns to the borrow page", async ({ page }) => {
  await openBorrow(page);
  await connectWallet(page);
  await page.locator("#deposit-amount").fill("");
  await page.getByLabel(CONSENT).check();
  const more = (await borrowFor(1.6)) / 20n;
  await page.locator("#borrow-amount").fill(fmt(more));
  await expect(page.getByTestId("health-after-value")).toHaveText(/^1\.\d\d$/, { timeout: 20_000 });
  await expect(page.getByRole("button", { name: "Borrow", exact: true })).toBeEnabled();
  await page.getByRole("button", { name: "Borrow", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/loan/${account}$`, "i"), { timeout: 40_000 });
  // The loan had debt before this borrow, so "Your loan is open" would be wrong: the page shows the loan and no card.
  await expect(page.getByTestId("health-factor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("loan-opened")).toHaveCount(0);
  // The guard setup keeps its own, longer box (it adds the sale of stock).
  await page.getByLabel(CONSENT_TEXT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is on.", { timeout: 30_000 });
  await expect(page.getByTestId("plate-trigger")).toHaveText("1.15", { timeout: 20_000 });
  await page.screenshot({ path: "../logs/borrow-guard.png", fullPage: true });
  // The card was for that arrival only: a new load of the same address has none.
  await page.reload();
  await expect(page.getByTestId("health-factor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("loan-opened")).toHaveCount(0);
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`/borrow/${account}$`, "i"));
});

test("a link to the loan page never shows the loan-open card: it needs this tab's own mark", async ({ page }) => {
  await page.goto(`/loan/${account}?opened=1`);
  await expect(page.getByTestId("health-factor")).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId("loan-opened")).toHaveCount(0);
});

