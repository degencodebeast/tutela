import { spawnSync, execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { installWallet, rpc, wallet } from "../e2e/wallet";
import { builderCodeSuffix } from "../lib/builderCode";

// The pieces the demo staging spec shares with the rehearsal conductor: chain commands through backend/bin/rehearse, the real
// keeper run once, and the page steps (connect, setup). The rehearsal spec keeps its own copies, so a change here never changes it.

export const ROOT = path.join(process.cwd(), "..");
export const BIN = process.env.REHEARSAL_BIN ?? "";
export const LOGS = path.join(ROOT, "logs");
// The borrow page asks only the two eligibility statements; the guard setup adds the sale.
export const BORROW_CONSENT = "I confirm I am not a US person and am eligible under my local law.";
export const CONSENT =
  "I confirm I am not a US person, am eligible under my local law, and understand the guard sells part of my stock to repay my loan.";
const sharedConfig = JSON.parse(readFileSync(path.join(ROOT, "config", "tutela.json"), "utf8")) as { builderCode: { value: string } };
const SUFFIX = builderCodeSuffix(sharedConfig.builderCode.value).slice(2).toLowerCase();

export type Snap = { block: number; time: number; oraclePrice: string; poolPrice: string; borrower?: string; healthFactor?: string; borrowCount?: string };
export type ReceiptFields = Record<string, string>;
export type ReceiptOut = { txHash: string; blockNumber: number; fields: ReceiptFields };
export type Liquidation = { healthBefore: string; healthAfter: string; debtUsdBefore: string; debtUsdAfter: string; collateralUsdBefore: string; collateralUsdAfter: string; debtClosed: boolean; txHash: string; liquidator: string; debtRepaid: string; stockSeized: string; premiumRestoredRay: string };

export function chain<T = unknown>(...args: string[]): T {
  const out = execFileSync(path.join(BIN, "rehearse"), args, { encoding: "utf8", timeout: 10 * 60_000, stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const lines = out.trim().split("\n");
  return JSON.parse(lines[lines.length - 1] ?? "{}") as T;
}

export function keeperOnce(label: string) {
  const r = spawnSync(path.join(BIN, "keeper"), ["-once"], { encoding: "utf8", timeout: 10 * 60_000, env: process.env });
  const text = `${r.stdout}\n${r.stderr}`;
  writeFileSync(path.join(LOGS, `keeper-${label}.log`), text);
  return { status: r.status, text };
}

export function minedHash(text: string, loanAddress: string): string | null {
  const re = /loan (0x[0-9a-fA-F]{40}): protect mined \((0x[0-9a-fA-F]{64})\)/g;
  for (const m of text.matchAll(re)) if (m[1]!.toLowerCase() === loanAddress.toLowerCase()) return m[2]!;
  return null;
}

export const receiptsOf = (borrower: string) => chain<ReceiptOut[]>("receipts", "-borrower", borrower);
export const wadToText = (wad: string) => (Number(BigInt(wad) / 10n ** 12n) / 1e6).toFixed(4);
export const hfNumber = (wad: string) => Number(BigInt(wad) / 10n ** 12n) / 1e6;
export const units = (v: string, decimals: number, places = 2) => (Number(BigInt(v)) / 10 ** decimals).toFixed(places);

export async function endsWithBuilderCode(hash: string) {
  const tx = await rpc<{ input: string }>("eth_getTransactionByHash", [hash]);
  expect(tx.input.toLowerCase().endsWith(SUFFIX), `calldata of ${hash} ends with the Builder Code`).toBe(true);
}

/** Every fork screen carries the same tag; this is the check each demo step runs on its screen. */
export async function expectForkTag(page: Page) {
  await expect(page.getByText("Replay on a copy of Base").first()).toBeVisible({ timeout: 60_000 });
}

export async function openLoan(page: Page, account: string) {
  await installWallet(page, account);
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  await page.goto(`/loan/${account}`);
  await expect(page.getByTestId("health-factor")).toBeVisible();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
}

export async function connectWallet(page: Page, account: string) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toContainText(account.slice(0, 6));
}

export async function runSetup(page: Page) {
  await page.getByLabel(CONSENT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract.");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is on.", { timeout: 30_000 });
}

export async function pageWrites(page: Page) {
  return (await wallet(page)).hashes;
}
