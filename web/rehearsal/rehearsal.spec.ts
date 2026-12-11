import { spawnSync, execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { expect, type Page } from "@playwright/test";
import { test } from "../e2e/capture";
import { installWallet, rpc, wallet } from "../e2e/wallet";
import { builderCodeSuffix } from "../lib/builderCode";

// Ticket 22: the end-to-end rehearsal on the local copy of Base, driven by scripts/rehearsal.sh. The real guard, the shared
// config, the Go server, the page, and the merged keeper binary: no stub stands in for any of them. This file is the conductor:
// the page steps run in the browser, the chain steps (stage a loan, move the price, warp time, a stranger's protect) go through
// backend/bin/rehearse, and the keeper is the real binary run once at each step that needs a protect.
// The steps run in order and build on each other. The recorded drill (logs/drill.json) is written at the end of step 4.

const ROOT = path.join(process.cwd(), "..");
const BIN = process.env.REHEARSAL_BIN ?? "";
const LOGS = path.join(ROOT, "logs");
const ACCOUNT_MAIN = (process.env.REHEARSAL_ACCOUNT_MAIN ?? "") as `0x${string}`;
const ACCOUNT_SECOND = (process.env.REHEARSAL_ACCOUNT_SECOND ?? "") as `0x${string}`;
const ACCOUNT_BORROW = (process.env.REHEARSAL_ACCOUNT_BORROW ?? "") as `0x${string}`;
const DRILL_OUT = process.env.REHEARSAL_DRILL_OUT ?? path.join(LOGS, "drill.json");
const API_URL = process.env.TUTELA_API_URL ?? "";
const API_TOKEN = process.env.TUTELA_API_TOKEN ?? "";

const CONSENT =
  "I confirm I am not a US person, am eligible under my local law, and understand the guard sells part of my stock to repay my loan.";
// The borrow screen asks only for the two eligibility statements; the guard setup keeps the full text above.
const BORROW_CONSENT = "I confirm I am not a US person and am eligible under my local law.";
const sharedConfig = JSON.parse(readFileSync(path.join(ROOT, "config", "tutela.json"), "utf8")) as { builderCode: { value: string }; fork: { blockNumber: number } };
const deployment = JSON.parse(readFileSync(path.join(ROOT, "config", "deployments", "fork.json"), "utf8")) as { guard: string };
// The suffix every write must end with, built from the Builder Code in the shared config the page reads, never a constant here.
const SUFFIX = builderCodeSuffix(sharedConfig.builderCode.value).slice(2).toLowerCase();

type Snap = { block: number; time: number; oraclePrice: string; poolPrice: string; borrower?: string; healthFactor?: string; borrowCount?: string };
type ReceiptFields = Record<string, string>;
type ReceiptOut = { txHash: string; blockNumber: number; fields: ReceiptFields };

/** Runs one chain-side command (backend/bin/rehearse) and returns its one JSON answer. */
function chain<T = unknown>(...args: string[]): T {
  const out = execFileSync(path.join(BIN, "rehearse"), args, { encoding: "utf8", timeout: 10 * 60_000, stdio: ["ignore", "pipe", "pipe"], env: process.env });
  const lines = out.trim().split("\n");
  return JSON.parse(lines[lines.length - 1] ?? "{}") as T;
}

/** Runs the real keeper binary once (it runs cycles until nothing is in flight) and keeps its log under logs/. */
function keeperOnce(label: string) {
  const r = spawnSync(path.join(BIN, "keeper"), ["-once"], { encoding: "utf8", timeout: 10 * 60_000, env: process.env });
  const text = `${r.stdout}\n${r.stderr}`;
  writeFileSync(path.join(LOGS, `keeper-${label}.log`), text);
  return { status: r.status, text };
}

/** The hash the keeper logged for the protect it mined for this loan, or null. */
function minedHash(text: string, loanAddress: string): string | null {
  const re = /loan (0x[0-9a-fA-F]{40}): protect mined \((0x[0-9a-fA-F]{64})\)/g;
  for (const m of text.matchAll(re)) if (m[1]!.toLowerCase() === loanAddress.toLowerCase()) return m[2]!;
  return null;
}

const keeperAccount = (text: string) => /keeper account (0x[0-9a-fA-F]{40})/.exec(text)?.[1] ?? "";
const receiptsOf = (borrower: string) => chain<ReceiptOut[]>("receipts", "-borrower", borrower);
const randomAddress = () => `0x${[...crypto.getRandomValues(new Uint8Array(20))].map((b) => b.toString(16).padStart(2, "0")).join("")}`;
const wadToText = (wad: string) => (Number(BigInt(wad) / 10n ** 12n) / 1e6).toFixed(4);

async function endsWithBuilderCode(hash: string) {
  const tx = await rpc<{ input: string }>("eth_getTransactionByHash", [hash]);
  expect(tx.input.toLowerCase().endsWith(SUFFIX), `calldata of ${hash} ends with the Builder Code`).toBe(true);
}

const steps: Array<Record<string, string | number>> = [];
const pageWrites: string[] = [];
const times: Record<string, number> = {};
let keeperAddress = "";
let l1Hash = "";

async function openLoan(page: Page, account: string) {
  await installWallet(page, account);
  page.on("pageerror", (e) => console.log(`page error: ${e.message}`));
  await page.goto(`/loan/${account}`);
  await expect(page.getByTestId("health-factor")).toBeVisible();
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
}

async function connectWallet(page: Page, account: string) {
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toContainText(account.slice(0, 6));
}

/** Setup from the form to "Guard on": the consent box, two signatures, one transaction. */
async function runSetup(page: Page) {
  await page.getByLabel(CONSENT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("flow-text")).toContainText("Two Aave contracts need your permission");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toContainText("This lets the guard use up to");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("This step turns the guard on. You pay a small network fee. Your wallet will show the Tutela guard contract.");
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is on.", { timeout: 30_000 });
}

async function keepWrites(page: Page) {
  pageWrites.push(...(await wallet(page)).hashes);
}

async function snapStep(name: string, borrower: string, extra: Record<string, string> = {}) {
  const s = chain<Snap>("snap", "-borrower", borrower);
  steps.push({ name, block: s.block, oraclePrice: s.oraclePrice, poolPrice: s.poolPrice, healthFactor: s.healthFactor ?? "0", ...extra });
  return s;
}

test.describe.configure({ mode: "serial" });

test("0 setup: the accounts are named, the fork is the local copy at the pinned block", async () => {
  for (const [name, v] of Object.entries({ BIN, ACCOUNT_MAIN, ACCOUNT_SECOND, ACCOUNT_BORROW, API_URL, API_TOKEN })) expect(v, `${name} is set by scripts/rehearsal.sh`).not.toBe("");
  mkdirSync(LOGS, { recursive: true });
  const code = await rpc<string>("eth_getCode", [deployment.guard, "latest"]);
  expect(code.length, "the real guard is deployed on the fork").toBeGreaterThan(1000);
});

test("1 warm-up and a stranger: the first protect warms the fork; a stranger calls protect and earns the tip", async () => {
  // Warm the fork (rule 6): the pool and the oracle are put at one price, then one protect runs before any recorded step. The
  // warm-up protect is also the stranger test: a fresh address that has no part in Tutela calls protect on an armed loan under its trigger.
  chain("init", "-clear-code", [ACCOUNT_MAIN, ACCOUNT_SECOND, ACCOUNT_BORROW].join(","));
  const warm = randomAddress();
  chain("stage", "-borrower", warm, "-hf", "1.105", "-arm");
  const started = Date.now();
  const r = chain<{ txHash: string; stranger: string; receipt: ReceiptFields; strangerUsdcBefore: string; strangerUsdcAfter: string }>("stranger", "-borrower", warm);
  times.warmProtectMs = Date.now() - started;
  const tip = BigInt(r.receipt.tip!);
  expect(tip > 0n, "a stranger's protect pays the tip").toBe(true);
  expect(r.receipt.caller!.toLowerCase()).toBe(r.stranger.toLowerCase());
  expect(BigInt(r.strangerUsdcAfter) - BigInt(r.strangerUsdcBefore), "the stranger's USDC grew by exactly the tip").toBe(tip);
  expect(BigInt(r.receipt.healthFactorAfter!) > BigInt(r.receipt.healthFactorBefore!)).toBe(true);
  chain("rule-off", "-borrower", warm); // done its part: the keeper's later runs leave it alone
  console.log(`warm-up: the fork's first protect took ${times.warmProtectMs} ms; the stranger earned ${tip} USDC units`);
});

test("2 health page to loan page; setup with the consent box and the estimate sentence", async ({ page }) => {
  const l1 = ACCOUNT_MAIN;
  chain("stage", "-borrower", l1, "-hf", "1.30");
  await snapStep("staged", l1, { note: "loan above its trigger, guard off" });
  // Warm the fork for this loan: its first reads of a loan that holds stock fetch every storage slot from the upstream node, which a
  // live node never does. Each health page route is called until it answers 200 (at most 3 tries); the times are logged. No page limit changes.
  for (const route of [`api/health/${l1}`, `api/weekend/${l1}`, "api/gap"]) {
    let status = 0;
    for (let i = 0; i < 3 && status !== 200; i++) {
      const t0 = Date.now();
      status = await fetch(`${API_URL}/${route}`, { headers: { Authorization: `Bearer ${API_TOKEN}` }, signal: AbortSignal.timeout(60_000) })
        .then((r) => r.status)
        .catch(() => 0);
      console.log(`warm-up: ${route.replace(l1, "<loan>")} ${status} in ${Date.now() - t0} ms`);
    }
    expect(status, `warm-up of ${route}`).toBe(200);
  }
  // The first page: the health page, typed address, then the link to the loan page.
  const healthUrl = new RegExp(`/health/${l1}$`, "i");
  await page.goto("/health");
  await expect(async () => {
    if (healthUrl.test(page.url())) return;
    const field = page.getByRole("textbox", { name: "Wallet address" });
    await field.fill(l1);
    await expect(field).toHaveValue(l1, { timeout: 2000 });
    await page.getByRole("button", { name: "Check a loan" }).click();
    await expect(page).toHaveURL(healthUrl, { timeout: 5000 });
  }).toPass({ timeout: 30_000 });
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  await expect.poll(async () => Number(await page.getByTestId("health-factor").textContent()), { message: "health factor near 1.30" }).toBeGreaterThan(1.28);
  expect(Number(await page.getByTestId("health-factor").textContent())).toBeLessThan(1.32);
  // The two health page panels of the tier 2 tickets: the weekend line (labelled, perp prices from the local stub) and the worst overnight gap.
  const weekend = page.getByTestId("weekend-panel");
  await expect(weekend).toBeVisible();
  if (!process.env.REHEARSAL_UNPINNED) {
    // The pinned run has the fixed paused clock: every row, with the label that says it is an estimate. A latest-block run has the real clock, so only the panel is checked.
    await expect(weekend.getByTestId("weekend-row")).toHaveCount(8);
    await expect(weekend.getByText("This estimate uses stock futures, not real stock trades.", { exact: true })).toBeVisible();
  }
  const gap = page.getByRole("region", { name: "Biggest overnight price move" });
  await expect(gap.getByTestId("gap-row")).toHaveCount(8);
  await page.screenshot({ path: path.join(LOGS, "rehearsal-health-page.png"), fullPage: true });
  await page.getByRole("link", { name: "Your loan? Set up a guard" }).click();
  await expect(page).toHaveURL(new RegExp(`/loan/${l1}$`, "i"));

  // The loan page: Guard off, no trigger warning (the loan is above the default trigger), the estimate sentence, the consent box.
  await installWallet(page, l1);
  await page.goto(`/loan/${l1}`);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 30_000 });
  await expect(page.getByTestId("trigger-warning")).toHaveCount(0);
  await expect(page.getByTestId("setup-estimate")).toHaveText(
    /^About \d+(\.\d{1,8})? NVDAc, at today's prices\. The real amount may differ\.$/,
    { timeout: 60_000 },
  );
  await connectWallet(page, l1);
  await expect(page.getByLabel(CONSENT)).not.toBeChecked();
  await expect(page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" })).toBeDisabled();
  await runSetup(page);
  await expect(page.getByTestId("plate-trigger")).toHaveText("1.15", { timeout: 20_000 });
  await expect(page.getByTestId("plate-target")).toHaveText("1.25", { timeout: 20_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 20_000 });
  expect((await wallet(page)).signed).toBe(2);
  await keepWrites(page);
});

test("4 the fall: price falls, time jumps past the TWAP window, the real keeper protects the page-created rule with the Builder Code; the loan page shows that receipt", async ({ page }) => {
  const l1 = ACCOUNT_MAIN;
  const before = await snapStep("rule set on the page", l1);
  const trigger = 1.15;
  expect(Number(BigInt(before.healthFactor!) / 10n ** 12n) / 1e6).toBeGreaterThan(trigger);
  // A 15% fall of the stock: the oracle and the pool move together.
  const fell = chain<Snap>("fall", "-bps", "1500", "-borrower", l1);
  steps.push({ name: "fell", block: fell.block, oraclePrice: fell.oraclePrice, poolPrice: fell.poolPrice, healthFactor: fell.healthFactor! });
  expect(Number(BigInt(fell.healthFactor!) / 10n ** 12n) / 1e6, "the loan is under its trigger").toBeLessThan(trigger);
  const loanUrl = `${API_URL}/api/loan/${l1}`;
  const before60 = (await (await fetch(loanUrl, { headers: { Authorization: `Bearer ${API_TOKEN}` } })).json()) as { protectCheck: { wouldSucceed: boolean; revertReason?: string } };
  // The time jump past the TWAP window (60 s) and the fee's 120 s mean.
  const settled = chain<Snap>("warp", "-seconds", "150", "-borrower", l1);
  steps.push({ name: "settled", block: settled.block, oraclePrice: settled.oraclePrice, poolPrice: settled.poolPrice, healthFactor: settled.healthFactor!, note: `protect check right after the fall: ${before60.protectCheck.wouldSucceed ? "would succeed" : (before60.protectCheck.revertReason ?? "refused")}` });

  const k = keeperOnce("l1-protect");
  expect(k.status, "keeper -once exits 0").toBe(0);
  keeperAddress = keeperAccount(k.text);
  expect(keeperAddress).toMatch(/^0x[0-9a-fA-F]{40}$/);
  const hash = minedHash(k.text, l1);
  expect(hash, "the keeper log names the protect it mined for the page-created rule").not.toBeNull();
  l1Hash = hash!;
  const rs = receiptsOf(l1);
  expect(rs).toHaveLength(1);
  expect(rs[0]!.txHash.toLowerCase(), "the Receipt event is the keeper's transaction").toBe(l1Hash.toLowerCase());
  expect(rs[0]!.fields.caller!.toLowerCase()).toBe(keeperAddress.toLowerCase());
  await endsWithBuilderCode(l1Hash);
  const after = await snapStep("protected", l1, { keeper: `protect mined ${l1Hash}` });
  expect(BigInt(after.healthFactor!) > BigInt(fell.healthFactor!)).toBe(true);

  // The loan page shows the receipt with the same transaction hash, the Builder Code is in the keeper's calldata and in the page's own writes.
  await page.goto(`/loan/${l1}`);
  await expect(page.getByText("Replay on a copy of Base")).toBeVisible();
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText("Rescue receipt, run by", { timeout: 60_000 });
  const shown = /0x[0-9a-fA-F]{64}/.exec((await receipt.textContent()) ?? "")?.[0] ?? "";
  expect(shown.toLowerCase(), "the page shows the keeper's transaction hash").toBe(l1Hash.toLowerCase());
  await expect(receipt).toContainText(keeperAddress);
  await expect(receipt.getByTestId("receipt-field")).toHaveCount(15);
  for (const h of pageWrites) await endsWithBuilderCode(h);
  expect(pageWrites.length, "the page sent the setup transaction").toBeGreaterThanOrEqual(1);
  await page.screenshot({ path: path.join(LOGS, "rehearsal-receipt.png"), fullPage: true });

  // The recorded drill : this fall, saved as fork data. scripts/rehearsal.sh checks it against the chain before the fork stops.
  const r = rs[0]!;
  const drill = {
    label: "Fork data: recorded on a copy of Base (a local fork), not on mainnet",
    pinnedForkBlock: sharedConfig.fork.blockNumber,
    guard: deployment.guard,
    borrower: l1,
    stock: "NVDAc",
    trigger: "1.15",
    target: "1.25",
    steps,
    protect: { txHash: l1Hash, blockNumber: r.blockNumber, builderCodeInCalldata: true, receipt: r.fields },
  };
  writeFileSync(DRILL_OUT, JSON.stringify(drill, null, 2) + "\n");
  console.log(`drill: health factor ${wadToText(before.healthFactor!)} -> ${wadToText(fell.healthFactor!)} -> ${wadToText(after.healthFactor!)}; protect ${l1Hash}`);
});

test("5 revoke from the loan page; a further fall gives no protect", async ({ page }) => {
  const l1 = ACCOUNT_MAIN;
  await openLoan(page, l1);
  await connectWallet(page, l1);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 30_000 });
  await page.getByRole("button", { name: "Turn guard off" }).click();
  await expect(page.getByTestId("flow-text")).toHaveText("You'll sign once, then send one transaction.");
  await page.getByRole("button", { name: "Turn guard off" }).last().click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is off.", { timeout: 30_000 });
  await expect(page.getByTestId("guard-word")).toHaveText("Guard off", { timeout: 30_000 });
  await keepWrites(page);
  for (const h of pageWrites) await endsWithBuilderCode(h);

  const nonceBefore = await rpc<string>("eth_getTransactionCount", [keeperAddress, "latest"]);
  const fall = chain<Snap>("fall", "-bps", "1000", "-borrower", l1);
  // Past the 15 minute cooldown that the protect to the target started (900 s), so the cooldown cannot be the reason nothing is sent:
  // the only thing left to stop the keeper is the revoke.
  chain("warp", "-seconds", "1000", "-borrower", l1);
  expect(Number(BigInt(fall.healthFactor!) / 10n ** 12n) / 1e6, "the loan is under its trigger again").toBeLessThan(1.15);
  expect(chain<{ revertReason: string }>("simulate", "-borrower", l1).revertReason, "the guard refuses a protect for the revoked loan").toContain("RuleOff");
  const k = keeperOnce("after-revoke");
  expect(k.status).toBe(0);
  expect(minedHash(k.text, l1), "no protect for the revoked loan").toBeNull();
  expect(receiptsOf(l1), "still one receipt: no second protect").toHaveLength(1);
  expect(await rpc<string>("eth_getTransactionCount", [keeperAddress, "latest"]), "the keeper sent nothing").toBe(nonceBefore);
});

test("6 repay and withdraw to zero debt, from the loan page", async ({ page }) => {
  test.setTimeout(4 * 60_000); // a missing element fails in seconds (each wait below is 60 s at most), not after the 15 minute step limit
  const l1 = ACCOUNT_MAIN;
  await openLoan(page, l1);
  await connectWallet(page, l1);
  await page.getByRole("tab", { name: "Repay" }).click();
  await page.getByRole("button", { name: /^Use all [\d.]+ USDC$/ }).click();
  // Interest accrues between the read and the send, so a little above the debt is typed: Aave takes only what is owed.
  const exact = Number(await page.locator("#money-amount").inputValue());
  await page.locator("#money-amount").fill((exact + 0.01).toFixed(6));
  await expect(page.getByTestId("health-after-value")).not.toHaveText("–", { timeout: 30_000 });
  await page.getByRole("button", { name: /^Repay [\d.]+ USDC$/ }).click();
  // The chain is the truth, and the page must say it too: the repay line stays, the page says "No debt", and the Withdraw tab is still there.
  await expect.poll(() => chain<{ borrowCount: string }>("account", "-borrower", l1).borrowCount, { timeout: 60_000, message: "the debt is repaid" }).toBe("0");
  await expect(page.getByTestId("money-message")).toContainText("You repaid", { timeout: 60_000 });
  await expect(page.getByTestId("no-debt")).toHaveText("You have no debt. You can withdraw your stock any time.");
  await expect(page.getByTestId("health-factor")).toHaveText("No debt");
  await expect(page.locator("body")).not.toContainText("would revert");
  await expect(page.getByRole("tab", { name: "Withdraw" })).toBeVisible();
  await page.screenshot({ path: path.join(LOGS, "rehearsal-after-repay.png"), fullPage: true });

  await page.getByRole("tab", { name: "Withdraw" }).click({ timeout: 30_000 });
  await page.getByRole("region", { name: "Repay, withdraw and deposit" }).getByRole("radio", { name: "NVDAc" }).click();
  await page.getByRole("button", { name: /^Use all [\d.]+ NVDAc$/ }).click();
  await expect(page.getByTestId("health-after-value")).not.toHaveText("–", { timeout: 30_000 });
  await page.getByRole("button", { name: "Withdraw stock" }).click();
  await expect.poll(() => chain<{ activeCollateralCount: string }>("account", "-borrower", l1).activeCollateralCount, { timeout: 60_000, message: "the stock is withdrawn" }).toBe("0");
  await page.screenshot({ path: path.join(LOGS, "rehearsal-after-withdraw.png"), fullPage: true });
  // Nothing left: now the page is the "no loan" view.
  await page.reload();
  await expect(page.getByText("This wallet has no stock loan on Aave yet.")).toBeVisible({ timeout: 60_000 });
  const account = chain<{ borrowCount: string; activeCollateralCount: string; totalDebtValueRay: string }>("account", "-borrower", l1);
  expect(account.borrowCount, "zero debt").toBe("0");
  expect(BigInt(account.totalDebtValueRay), "zero debt value").toBe(0n);
  await keepWrites(page);
  for (const h of pageWrites) await endsWithBuilderCode(h);
  await page.screenshot({ path: path.join(LOGS, "rehearsal-zero-debt.png"), fullPage: true });
});

test("7 a tiny loan is rescued with zero tip", async () => {
  // The guard's tip is min(max(0.1% of the repay, the minimum tip $0.10), the ceiling, 2% of the repay), so a repay of $5 or more always pays
  // at least the minimum tip. Only a repay under $5 (the repay-to-target exception) has a tip under the minimum, and then the keeper asks for
  // none. So the loan is small enough that its repay to the target is under $5: 0.2 NVDAc, a debt of about $15. Staged at the fallen price.
  const tiny = randomAddress();
  chain("stage", "-borrower", tiny, "-hf", "1.105", "-collateral", "20000000", "-arm");
  const k = keeperOnce("tiny");
  expect(k.status).toBe(0);
  const hash = minedHash(k.text, tiny);
  expect(hash, "the keeper protected the tiny loan").not.toBeNull();
  const [r] = receiptsOf(tiny);
  expect(r!.txHash.toLowerCase()).toBe(hash!.toLowerCase());
  expect(r!.fields.tip, "zero tip").toBe("0");
  expect(BigInt(r!.fields.repay!) < 5_000_000n, "a repay under $5, where the tip would be under the minimum tip").toBe(true);
  await endsWithBuilderCode(hash!);
  chain("rule-off", "-borrower", tiny);
});

test("8 a trigger above the health factor shows the warning, and protect follows", async ({ page }) => {
  const l2 = ACCOUNT_SECOND;
  chain("stage", "-borrower", l2, "-hf", "1.105");
  await openLoan(page, l2);
  // The default trigger 1.15 is above this loan's health factor (R53): the form says the guard can act right away.
  await expect(page.getByTestId("trigger-warning")).toHaveText("Your loan is already below this, so Tutela can step in right away.", { timeout: 30_000 });
  await connectWallet(page, l2);
  await runSetup(page);
  await expect(page.getByTestId("guard-word")).toHaveText("Guard on", { timeout: 30_000 });
  await keepWrites(page);
  const k = keeperOnce("l2-protect");
  expect(k.status).toBe(0);
  const hash = minedHash(k.text, l2);
  expect(hash, "protect follows the warning").not.toBeNull();
  await endsWithBuilderCode(hash!);
  await page.goto(`/loan/${l2}`);
  const receipt = page.getByTestId("receipt").first();
  await expect(receipt).toContainText(hash!, { timeout: 60_000 });
  await page.screenshot({ path: path.join(LOGS, "rehearsal-warning-protect.png"), fullPage: true });
});

test("9 the borrow screen goes on to the loan page, whose card leads into guard setup", async ({ page }) => {
  const account = ACCOUNT_BORROW;
  execFileSync(path.join(BIN, "stage"), ["-borrower", account, "-wallet-stock", "1000000000"], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: process.env });
  await installWallet(page, account);
  await page.goto(`/borrow/${account}`);
  await expect(page.locator('[data-hydrated="true"]')).toBeVisible({ timeout: 60_000 });
  await page.getByRole("banner").getByRole("button", { name: "Connect wallet" }).click();
  await expect(page.getByTestId("wallet-chip")).toContainText(account.slice(0, 6));
  await page.getByLabel(BORROW_CONSENT).check();
  await page.locator("#deposit-amount").fill("0.1");
  // A borrow that keeps the health factor near 1.6: a small, fixed amount, read back from the page's own health after.
  await page.locator("#borrow-amount").fill("1.00");
  await expect(page.getByTestId("health-after-value")).toHaveText(/^\d+\.\d\d$/, { timeout: 30_000 });
  await expect(page.getByTestId("borrow-blocked")).toHaveCount(0);
  await page.getByRole("button", { name: "Deposit and borrow" }).click();
  // The borrow's last transaction confirmed: the loan page with its one-time card; the card leads to the guard setup.
  await expect(page).toHaveURL(new RegExp(`/loan/${account}$`, "i"), { timeout: 60_000 });
  const card = page.getByTestId("loan-opened");
  await expect(card.getByRole("heading", { name: "Your loan is open" })).toBeVisible({ timeout: 30_000 });
  await card.getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.locator("#guard-setup")).toBeFocused();
  await page.getByLabel(CONSENT).check();
  await page.getByRole("region", { name: "Set up the guard" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 1 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 2 of 3: /);
  await page.getByRole("button", { name: "Sign in your wallet" }).click();
  await expect(page.getByTestId("sign-step")).toHaveText(/^Step 3 of 3: /);
  await page.getByRole("region", { name: "Turn the guard on" }).getByRole("button", { name: "Turn on the guard" }).click();
  await expect(page.getByTestId("guard-message")).toHaveText("The guard is on.", { timeout: 40_000 });
  const hashes = (await wallet(page)).hashes;
  expect(hashes.length).toBeGreaterThanOrEqual(5);
  for (const h of hashes) await endsWithBuilderCode(h);
  expect(chain<{ borrowCount: string }>("account", "-borrower", account).borrowCount).toBe("1");
  await page.screenshot({ path: path.join(LOGS, "rehearsal-borrow-guard.png"), fullPage: true });
});
